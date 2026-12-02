/**
 * Commander Staff Dashboard - /commander/dashboard
 *
 * #SMARTERDESIGN (Dan, 2026-11-27): six steel-rimmed section panels, each
 * with its seal, a live title and its feature buttons, all on one screen.
 * Wave 5A: Fixed upgrade tier modal & free-mode pricing, deduplicated feature
 * links, venue-timezone Hard Stop countdown, and lazy-loaded Live Room Pulse
 * Bar + '/' Quick-Jump Feature Search (keeping First Load JS under budget).
 * NO EMOJIS - Lucide icons only.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import { Lock, StopCircle, Activity, Award, BadgeCheck, BarChart3, Bell, BellRing, Building2, CalendarClock, CalendarDays, ClipboardList, Clock, DollarSign, Download, FileBarChart, FileText, Gauge, Gavel, Gift, HardDriveDownload, HeartHandshake, Hourglass, Info, Landmark, LayoutDashboard, LayoutGrid, LayoutTemplate, LineChart, ListOrdered, Map, Medal, Megaphone, Monitor, Moon, MoveRight, PieChart, PlusCircle, Receipt, Repeat, RotateCw, Rss, Settings, ShieldAlert, Shuffle, SlidersHorizontal, Spade, Sparkles, Star, Store, Tablet, Tag, Ticket, Timer, TrendingDown, Trophy, Tv, Upload, UserCheck, UserCog, UserSquare, Users, Video, Wrench } from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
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
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import { apiData, readJson } from '../../src/lib/commander/apiShape';
import { browserTimeZone, zonedParts } from '../../src/lib/commander/businessDate';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';

const DashboardPulseBar = dynamic(
  () => import('../../src/components/commander/dashboard/DashboardPulseBar'),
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
    title: 'Waitlist',
    subtitle: 'Players, Memberships, Kiosk',
    seal: '/images/smarterdesign/headers/players-seal.webp',
    features: [
      { label: 'Desk View', href: '/commander/waitlist/desk', Icon: ClipboardList },
      { label: 'Player Maintenance', href: '/commander/members', Icon: UserCog },
      { label: 'Player Kiosk', href: '/commander/kiosk', Icon: Tablet },
      { label: 'Member Import', href: '/commander/member-import', Icon: Upload },
      { label: 'Membership Plans', href: '/commander/membership-plans', Icon: BadgeCheck },
      { label: 'Player Display', href: '/commander/displays/waitlist', Icon: Monitor },
    ] },
  {
    id: 'tournaments',
    title: 'Tournaments & Events',
    subtitle: 'Tournaments, Leagues & Free Rolls, Clock',
    seal: '/images/smarterdesign/headers/poker_mtt-seal.webp',
    features: [
      { label: 'Tournament Manager', href: '/commander/tournaments', Icon: Trophy },
      { label: 'Tournament Templates', href: '/commander/tournament-settings', Icon: LayoutTemplate },
      { label: 'Tournament Clocks', href: '/commander/displays?filter=clock', Icon: Tv },
      { label: 'Leagues', href: '/commander/leagues', Icon: Medal },
      { label: 'Clock Setup', href: '/commander/clock-setup', Icon: Timer },
      { label: 'Free Rolls', href: '/commander/leagues?tab=freerolls', Icon: Ticket },
      { label: 'Tournament Calendar', href: '/commander/tournament-maintenance', Icon: CalendarDays },
      { label: 'Tournament Director', href: '/commander/tournament-controls', Icon: Gavel },
    ] },
  {
    id: 'floor',
    title: 'Tables & Floor',
    subtitle: 'Tables, Dealers, Floor Ops',
    seal: '/images/smarterdesign/headers/commander-tables-seal.webp',
    features: [
      { label: 'Tables & Floor', href: '/commander/tables', Icon: LayoutGrid },
      { label: 'Table Assignments', href: '/commander/table-assignments', Icon: Shuffle },
      { label: 'Floor Map', href: '/commander/floor', Icon: Map },
      { label: 'Open Cash Game', href: '/commander/open-game', Icon: PlusCircle },
      { label: 'Must-Move Games', href: '/commander/must-move', Icon: MoveRight },
      { label: 'Floor Calls', href: '/commander/floor-calls', Icon: BellRing },
      { label: 'Dealer Rotation', href: '/commander/dealer-rotation', Icon: RotateCw },
      { label: 'Table Tablets', href: '/commander/table-tablets', Icon: Tablet },
    ] },
  {
    id: 'staff',
    title: 'Staff & Operations',
    subtitle: 'Employees, Schedule, Config',
    seal: '/images/smarterdesign/headers/pnm-more-seal.webp',
    features: [
      { label: 'Cashier', href: '/commander/cashier', Icon: Landmark },
      { label: 'Employee Maintenance', href: '/commander/staff', Icon: Users },
      { label: 'Clock-In / Out', href: '/commander/time-clock', Icon: Clock },
      { label: 'Poker Room Functions', href: '/commander/poker-room', Icon: Building2 },
      { label: 'Staff Schedule', href: '/commander/schedule', Icon: CalendarClock },
      { label: 'Shift Handoff', href: '/commander/shift-handoff', Icon: Repeat },
      { label: 'Time Billing', href: '/commander/time-billing', Icon: Hourglass },
      { label: 'Incidents', href: '/commander/incidents', Icon: ShieldAlert },
      { label: 'Daily Presets', href: '/commander/room-presets', Icon: SlidersHorizontal },
    ] },
  {
    id: 'displays',
    title: 'Promotions & Displays',
    subtitle: 'TV Screens, Streaming, Alerts',
    seal: '/images/smarterdesign/headers/training-scenario-demo-seal.webp',
    features: [
      { label: 'TV Displays', href: '/commander/displays', Icon: Tv },
      { label: 'Comps', href: '/commander/comps', Icon: Gift },
      { label: 'Display: Announcements', href: '/commander/displays/announcements', Icon: Megaphone },
      { label: 'Display: Promotions', href: '/commander/displays/promotions', Icon: Sparkles },
      { label: 'Display: Leaderboard', href: '/commander/displays/leaderboard', Icon: ListOrdered },
      { label: 'Leaderboard Builder', href: '/commander/leaderboard-builder', Icon: Wrench },
      { label: 'Display: Combined', href: '/commander/displays/combined', Icon: LayoutDashboard },
      { label: 'Streaming', href: '/commander/streaming', Icon: Video },
      { label: 'Notifications', href: '/commander/notifications', Icon: Bell },
      { label: 'Promotions', href: '/commander/promotions', Icon: Tag },
      { label: 'Display: Dealers', href: '/commander/displays/dealers', Icon: UserSquare },
      { label: 'High Hands', href: '/commander/high-hands', Icon: Spade },
    ] },
  {
    id: 'reports',
    title: 'Reports & System',
    subtitle: 'Analytics, Configuration, Data',
    seal: '/images/smarterdesign/headers/reports-seal.webp',
    features: [
      { label: 'Reports Hub', href: '/commander/reports', Icon: FileBarChart },
      { label: 'Tournament Results', href: '/commander/reports/tournament-results', Icon: Award },
      { label: 'Daily Summary', href: '/commander/reports/daily-summary', Icon: FileText },
      { label: 'Revenue Report', href: '/commander/reports/revenue', Icon: DollarSign },
      { label: 'Staff Activity', href: '/commander/reports/staff-activity', Icon: UserCheck },
      { label: 'Player Activity', href: '/commander/reports/player-activity', Icon: Activity },
      { label: 'Analytics', href: '/commander/analytics', Icon: BarChart3 },
      { label: 'Analytics Daily', href: '/commander/reports/analytics-daily', Icon: LineChart },
      { label: 'Table Utilization', href: '/commander/reports/table-utilization', Icon: PieChart },
      { label: 'Waitlist Metrics', href: '/commander/reports/waitlist-metrics', Icon: Gauge },
      { label: 'Tax / W-2G', href: '/commander/reports/tax-compliance', Icon: Receipt },
      { label: 'Activity Feed', href: '/commander/activity', Icon: Rss },
      { label: 'Churn Prediction', href: '/commander/churn-prediction', Icon: TrendingDown },
      { label: 'Configuration', href: '/commander/settings', Icon: Settings },
      { label: 'System Info', href: '/commander/system-info', Icon: Info },
      { label: 'Close Day', href: '/commander/close-day', Icon: Moon },
      { label: 'Exports', href: '/commander/exports', Icon: Download },
      { label: 'Downloads', href: '/commander/downloads', Icon: HardDriveDownload },
      { label: 'Responsible Gaming', href: '/commander/responsible-gaming', Icon: HeartHandshake },
      { label: 'Marketplace', href: '/commander/marketplace', Icon: Store },
      { label: 'Reputation', href: '/commander/reputation', Icon: Star },
    ] },
];

export default function CommanderDashboard() {
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();

  useEffect(() => { busEmit.sessionStart('commander-dashboard'); }, []);
  const [staff, setStaff] = useState(null);
  const [activeCard, setActiveCard] = useState(null);
  const [currentTier, setCurrentTier] = useState('home_game');
  const [showUpgradeModal, setShowUpgradeModal] = useState(null);
  const [hardStop, setHardStop] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [tileBadges, setTileBadges] = useState({});
  const [showOpenRoomWizard, setShowOpenRoomWizard] = useState(false);
  const [showAnomalyRadar, setShowAnomalyRadar] = useState(false);

  // Old ?card=<id> links (and bookmarks) land on that section.
  useEffect(() => {
    if (!activeCard || !staff) return;
    const el = document.getElementById(`dashboard-${activeCard}`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' });
  }, [activeCard, staff]);

  // Auto-open card from ?card= query param (for back navigation)
  useEffect(() => {
    if (router.isReady && router.query.card) {
      const cardId = router.query.card;
      if (CARDS.find(c => c.id === cardId)) {
        setActiveCard(cardId);
      }
    }
  }, [router.isReady, router.query.card]);

  // Close upgrade modal on Escape
  useEffect(() => {
    if (!showUpgradeModal) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setShowUpgradeModal(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showUpgradeModal]);

  // Auth guard - validate localStorage AND Supabase session
  useEffect(() => {
    const controller = new AbortController();
    async function validateSession() {
      const stored = getStaffSession();
      if (!stored) {
        if (router.asPath !== '/commander/login') router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      let parsedStaff = null;
      try {
        const data = JSON.parse(stored);
        if (!data || (!data.id && !data.user_id)) {
          if (router.asPath !== '/commander/login') router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
          return;
        }
        parsedStaff = data;
        setStaff(data);
      } catch {
        if (router.asPath !== '/commander/login') router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }

      // Signed PIN-only floor terminal sessions authenticate via HMAC x-staff-session
      // without a Supabase Auth JWT; do not wipe them when getSession() returns null.
      if (!isValidPinStaffSession(parsedStaff)) {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (!session) {
            const { data: { session: refreshed } } = await supabase.auth.refreshSession();
            if (!refreshed) {
              localStorage.removeItem('commander_venue');
              localStorage.removeItem('commander_subscription');
              const remembered = localStorage.getItem('commander_remember');
              if (!remembered) {
                localStorage.removeItem('commander_staff');
                if (router.asPath !== '/commander/login') router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
              } else {
                if (router.asPath !== '/commander/login') router.push('/commander/login?expired=1').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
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
  }, [router]);

  // Hard Stop countdown logic (venue timezone aware)
  const fetchHardStop = useCallback(async (signal) => {
    const venueId = staff?.venue_id;
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/settings?venue_id=${venueId}`, signal ? { signal } : {});
      if (!res.ok) return;
      const json = await readJson(res);
      if (!json || json.success === false) return;
      const settings = apiData(json);
      if (settings.hard_stop_enabled && settings.hard_stop_time) {
        setHardStop(computeHardStopCountdown(settings.hard_stop_time, venueTimeZone));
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

  if (!staff) return (
    <div style={{ minHeight: '100vh', background: '#040D18', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ color: '#BDD0E2', fontSize: 14 }} role="status">Loading Dashboard...</div>
    </div>
  );

  return (
    <CommanderLayout title="Club Commander | Dashboard" backHref="/commander/dashboard" hideBack={true}>
      <SEOHead
        title="Commander Dashboard - Room Overview"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <div className="cmd-dashboard">
        {/* No-venue onboarding prompt for brand new owners */}
        {!staff.venue_id && (
          <div className="cmd-hardstop" role="status">
            <Info size={16} aria-hidden="true" />
            <span>No Venue Assigned Yet. Complete Venue Setup To Unlock Live Floor Tools.</span>
            <button
              type="button"
              className="sd-button sd-primary"
              style={{ minHeight: 34, padding: '4px 12px', fontSize: 12 }}
              onClick={() => router.push('/commander/onboarding')}
            >
              Set Up Venue
            </button>
          </div>
        )}

        {/* Hard Stop Countdown / Armed Banner */}
        {hardStop && hardStop.minutesLeft <= 30 ? (
          <div className={`cmd-hardstop ${hardStop.minutesLeft <= 15 ? 'is-urgent' : ''} ${hardStop.minutesLeft <= 5 ? 'is-pulsing' : ''}`} role="status">
            <StopCircle size={16} aria-hidden="true" />
            <span>Hard Stop In {hardStop.minutesLeft} Min. All Games Close At {hardStop.timeFormatted}</span>
          </div>
        ) : hardStop ? (
          <div className="cmd-hardstop is-armed" role="status">
            <StopCircle size={15} aria-hidden="true" />
            <span>Hard Stop Armed: {hardStop.timeFormatted}</span>
          </div>
        ) : null}

        {/* Compact Morning Pre-Flight & Anomaly Radar Action Triggers */}
        {staff.venue_id && canOpenRoom && (
          <div className="cmd-ops-bar">
            <button
              type="button"
              className="sd-button cmd-open-wizard-btn"
              aria-expanded={showAnomalyRadar}
              onClick={() => setShowAnomalyRadar((v) => !v)}
            >
              <ShieldAlert size={14} aria-hidden="true" />
              <span>Anomaly Radar</span>
            </button>
            <button
              type="button"
              className="sd-button cmd-open-wizard-btn"
              onClick={() => setShowOpenRoomWizard(true)}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>Open Room Wizard</span>
            </button>
          </div>
        )}

        {/* Lazy-loaded AI Floor & Cage Anomaly Radar */}
        {staff.venue_id && showAnomalyRadar && (
          <div style={{ margin: '0 0 14px' }}>
            <AnomalyRadarPanel venueId={staff.venue_id} compact />
          </div>
        )}

        {/* Lazy-loaded Live Room Pulse Bar, Quick-Launch Console & '/' Feature Search */}
        <DashboardPulseBar
          venueId={staff.venue_id || null}
          staffRole={staffRole}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onQuickJump={handleQuickJump}
          matchCount={flatMatches.length}
          topMatchLabel={flatMatches[0]?.label || ''}
          onPulseUpdate={setTileBadges}
        />

        <div className="cmd-sections">
          {filteredCards.map((card) => (
            <section
              key={card.id}
              id={`dashboard-${card.id}`}
              className={`sd-panel cmd-section ${activeCard === card.id ? 'is-target' : ''}`}
              aria-labelledby={`dashboard-${card.id}-title`}
            >
              <div className="cmd-section__head">
                <span className="cmd-section__seal" aria-hidden="true"><img src={card.seal} alt="" width="176" height="176" loading="lazy" decoding="async" /></span>
                <div className="cmd-section__copy">
                  <h2 id={`dashboard-${card.id}-title`} className="sd-section-title cmd-section__title">{card.title}</h2>
                  <p className="cmd-section__sub">{card.subtitle}</p>
                </div>
              </div>
              <div className="cmd-section__grid">
                {card.features.map((feat) => {
                  const baseHref = stripQuery(feat.href);
                  const isLocked = !canAccessRoute(currentTier, baseHref);
                  const { Icon } = feat;
                  const badgeCount = tileBadges[baseHref] || 0;
                  const isAlertBadge = baseHref === '/commander/floor-calls' || baseHref === '/commander/incidents';
                  return (
                    <button
                      key={`${feat.label}-${feat.href}`}
                      type="button"
                      className={`sd-button cmd-feature ${isLocked ? 'is-locked' : ''}`}
                      onClick={() => handleFeatureClick(feat)}
                      aria-label={isLocked ? `${feat.label} (Upgrade Required)` : feat.label}
                    >
                      <span className="cmd-feature__icon" aria-hidden="true"><Icon size={20} /></span>
                      <span className="cmd-feature__label">{feat.label}</span>
                      {badgeCount > 0 && !isLocked ? (
                        <span
                          className={`cmd-feature__badge ${isAlertBadge ? 'is-alert' : ''}`}
                          aria-label={`${badgeCount} Active`}
                        >
                          {badgeCount > 99 ? '99+' : badgeCount}
                        </span>
                      ) : null}
                      {isLocked ? <span className="cmd-feature__lock"><Lock size={12} aria-hidden="true" /> Upgrade</span> : null}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>

        {/* ── UPGRADE DIALOG ── */}
        {showUpgradeModal && (
          <div className="cmd-upgrade" role="presentation">
            <div className="cmd-upgrade__scrim" onClick={() => setShowUpgradeModal(null)} />
            <div className="sd-panel cmd-upgrade__card" role="dialog" aria-modal="true" aria-labelledby="cmd-upgrade-title">
              <h2 id="cmd-upgrade-title" className="sd-section-title">Upgrade Required</h2>
              <p className="cmd-upgrade__body">
                {showUpgradeModal.label} Requires The <strong>{showUpgradeModal.upgradeTierName}</strong> Plan
                {showUpgradeModal.freeMode ? (
                  <> ({showUpgradeModal.freeTagline})</>
                ) : showUpgradeModal.priceLabel ? (
                  <> At {showUpgradeModal.priceLabel}{showUpgradeModal.periodLabel}</>
                ) : null}.
              </p>
              <div className="cmd-upgrade__actions">
                <button type="button" className="sd-button" onClick={() => setShowUpgradeModal(null)}>Maybe Later</button>
                <button type="button" className="sd-button sd-primary" autoFocus onClick={() => { setShowUpgradeModal(null); router.push('/commander/settings?tab=subscription'); }}>View Plans</button>
              </div>
            </div>
          </div>
        )}
        {/* ── OPEN ROOM PRE-FLIGHT WIZARD (LAZY) ── */}
        {showOpenRoomWizard && (
          <OpenRoomWizardModal
            venueId={staff.venue_id || null}
            onClose={() => setShowOpenRoomWizard(false)}
            onOpened={() => fetchHardStop()}
          />
        )}
      </div>
      <InlineStyle css={`
        .cmd-dashboard { max-width: 1600px; margin: 0 auto; padding: 0 clamp(8px, 2vw, 24px) 96px; }
        .cmd-ops-bar { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin: 0 0 10px; }
        .cmd-open-wizard-btn.sd-button { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 5px 12px; font-size: 12px; font-weight: 700; border-color: #22D3EE66; background: #0D192E; color: #86DAFF; }
        .cmd-open-wizard-btn.sd-button:hover { border-color: #22D3EE; background: #132240; color: #F2F7FF; }
        .cmd-hardstop { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 10px; margin: 0 0 10px; padding: 10px 16px; border: 1px solid #22D3EE55; border-radius: 10px; background: #22D3EE14; color: #86DAFF; font-weight: 700; font-size: 13px; }
        .cmd-hardstop.is-armed { border-color: #445E77; background: #0A1829; color: #BDD0E2; font-weight: 600; padding: 7px 14px; }
        .cmd-hardstop.is-urgent { border-color: #EF444466; background: #EF44441a; color: #FCA5A5; }
        .cmd-hardstop.is-pulsing { animation: cmdPulse 2s infinite; }
        @keyframes cmdPulse { 0%, 100% { opacity: 1; } 50% { opacity: .55; } }
        .cmd-pulse-wrap { margin: 0 0 14px; display: grid; gap: 10px; padding: 12px 14px; }
        .cmd-pulse-top { display: grid; gap: 10px; }
        .cmd-pulse-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
        .cmd-pulse-title { display: inline-flex; align-items: center; gap: 7px; color: #86DAFF; font-size: 13px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
        .cmd-pulse-status-group { display: inline-flex; align-items: center; gap: 8px; }
        .cmd-room-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; border: 1px solid #445E77; }
        .cmd-room-pill.is-open { background: #10B9811a; border-color: #10B98155; color: #10B981; }
        .cmd-room-pill.is-closed { background: #EF44441a; border-color: #EF444455; color: #FCA5A5; }
        .cmd-room-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
        .cmd-pulse-refresh { width: 32px; height: 32px; display: grid; place-items: center; border-radius: 8px; border: 1px solid #445E77; background: #040D18; color: #BDD0E2; cursor: pointer; }
        .cmd-pulse-refresh:hover { border-color: #86DAFF; color: #86DAFF; }
        .cmd-pulse-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 8px; }
        .cmd-pulse-card { display: grid; gap: 4px; padding: 10px 12px; border-radius: 10px; border: 1px solid #2A4560; background: #040D18; text-align: left; cursor: pointer; transition: border-color .15s ease; }
        .cmd-pulse-card:hover:not(:disabled) { border-color: #86DAFF88; }
        .cmd-pulse-card:disabled { cursor: default; opacity: .75; }
        .cmd-pulse-card.is-alert { border-color: #EF444488; background: #EF444418; animation: cmdPulse 2s infinite; }
        .cmd-pulse-card__label { display: inline-flex; align-items: center; gap: 6px; color: #BDD0E2; font-size: 12px; font-weight: 600; }
        .cmd-pulse-card__val { font-size: 20px; font-weight: 800; line-height: 1.1; }
        .cmd-pulse-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding-top: 8px; border-top: 1px solid #2A4560; }
        .cmd-quick-strip { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .cmd-quick-btn.sd-button { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 5px 11px; font-size: 12px; font-weight: 600; }
        .cmd-jump-search { position: relative; display: flex; align-items: center; flex: 1 1 240px; max-width: 340px; }
        .cmd-jump-search__icon { position: absolute; left: 10px; color: #9FB3C8; pointer-events: none; }
        .cmd-jump-search__input { width: 100%; height: 38px; padding: 0 36px 0 32px; border-radius: 8px; border: 1px solid #445E77; background: #040D18; color: #F2F7FF; font-size: 13px; outline: none; }
        .cmd-jump-search__input:focus { border-color: #86DAFF; box-shadow: 0 0 0 2px #86DAFF33; }
        .cmd-jump-search__input::placeholder { color: #9FB3C8; }
        .cmd-jump-search__kbd { position: absolute; right: 9px; padding: 1px 6px; border-radius: 4px; border: 1px solid #445E77; background: #0A1829; color: #9FB3C8; font-size: 12px; font-family: monospace; pointer-events: none; }
        .cmd-jump-search__clear { position: absolute; right: 6px; width: 26px; height: 26px; display: grid; place-items: center; border: none; background: transparent; color: #BDD0E2; cursor: pointer; border-radius: 6px; }
        .cmd-jump-search__clear:hover { color: #F2F7FF; background: #132A42; }
        .cmd-jump-hint { font-size: 12px; color: #BDD0E2; }
        .cmd-jump-hint strong { color: #86DAFF; }
        .cmd-sections { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 460px), 1fr)); gap: clamp(10px, 1.6vw, 18px); }
        .cmd-section { display: grid; align-content: start; gap: 12px; scroll-margin-top: 90px; }
        .cmd-section.is-target { box-shadow: 0 0 0 2px #86DAFF66; }
        .cmd-section__head { display: grid; grid-template-columns: 52px minmax(0, 1fr); align-items: center; gap: 12px; }
        .cmd-section__seal { display: grid; place-items: center; width: 52px; height: 52px; padding: 3px; box-sizing: border-box; border-radius: 50%; background: conic-gradient(from 25deg, #6d94b1, #d8e7f3 12%, #3c5369 23%, #0d263b 35%, #a6c8e0 50%, #465d72 64%, #f4f9ff 78%, #234968 90%, #6d94b1); box-shadow: 0 0 0 1px #09121c, 0 0 0 2px #92aac0; }
        .cmd-section__seal img { width: 100%; height: 100%; object-fit: cover; border-radius: 50%; background: #06101b; }
        .cmd-section__title.sd-section-title { margin: 0; }
        .cmd-section__sub { margin: 2px 0 0; color: #BDD0E2; font-size: .82rem; }
        .cmd-section__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
        .cmd-feature.sd-button { position: relative; display: grid; grid-template-columns: 34px minmax(0, 1fr); align-items: center; gap: 8px; min-height: 52px; padding: 6px 10px; text-align: left; font-size: .98rem; }
        .cmd-feature__icon { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 50%; color: #E9F6FF; background: radial-gradient(circle at 35% 30%, #2e5a85, #0b2238 70%); box-shadow: 0 0 0 1px #09121c, 0 0 0 1.5px #7f9bb4; }
        .cmd-feature__label { min-width: 0; overflow-wrap: anywhere; }
        .cmd-feature__badge { position: absolute; top: -6px; right: -6px; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 800; background: #0C55C0; color: #F2F7FF; border: 2px solid #040D18; }
        .cmd-feature__badge.is-alert { background: #EF4444; color: #FFFFFF; }
        .cmd-feature.is-locked { opacity: .62; }
        .cmd-feature__lock { grid-column: 1 / -1; display: inline-flex; align-items: center; gap: 4px; justify-self: start; padding: 1px 7px; border: 1px solid #22D3EE66; border-radius: 999px; color: #86DAFF; font-size: 12px; letter-spacing: .04em; }
        .cmd-upgrade { position: fixed; inset: 0; z-index: 9999; display: grid; place-items: center; padding: 16px; }
        .cmd-upgrade__scrim { position: absolute; inset: 0; background: rgba(0, 0, 0, .7); }
        .cmd-upgrade__card { position: relative; width: min(100%, 460px); display: grid; gap: 12px; }
        .cmd-upgrade__body { margin: 0; color: #BDD0E2; line-height: 1.55; }
        .cmd-upgrade__body strong { color: #86DAFF; }
        .cmd-upgrade__actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
        @media (prefers-reduced-motion: reduce) { .cmd-hardstop.is-pulsing, .cmd-pulse-card.is-alert { animation: none; } }
      `} />
    </CommanderLayout>
  );
}
