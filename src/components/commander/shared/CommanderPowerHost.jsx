/**
 * Commander Power Host - Lazy-Loaded Global Staff Productivity Layer
 *
 * Mounted via next/dynamic({ ssr: false }) in pages/_app.js on authenticated
 * staff routes only (zero First-Load JS impact on login, kiosk, or TV displays).
 *
 * Provides:
 *  1. Global Command Palette (Cmd+K / Ctrl+K) with instant fuzzy navigation
 *     across all Commander staff screens, live Member search, live Open Table
 *     jump, 1-tap Floor Call dispatch, and Global Audio Mute toggle.
 *  2. Live Urgent Floor Call Alert Pill (bottom-right) whenever a high/urgent
 *     floor call is pending while staff work on another screen, with 1-tap
 *     Acknowledge and sound alert via shared soundEngine.
 *  3. Keyboard Shortcuts Cheat Sheet ('?' key) for Global, Waitlist Desk,
 *     Tables, and Cashier power shortcuts.
 *  4. Live Offline / Reconnect Status Pill with automatic offline mutation
 *     queue replay when connectivity returns.
 */
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import {
  Search, X, ArrowRight, Bell, Volume2, VolumeX, Keyboard,
  Table2, Users, CheckCircle2, Command, AlertTriangle, Sparkles, FlaskConical,
  BookOpen, Copy, Contrast, Moon, Sun, Monitor,
} from 'lucide-react';
import { SatinButton } from './Satin';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { identifyScannedMember, ID_LOOKUP_FAILED } from '../../../lib/commander/identifyScannedMember';
import { commanderFetch, commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';
import { canRoleAccessRoute } from '../../../lib/commander/roleAccess';
import useClubSwitchFollow, { isFloorRoute } from '../../../lib/commander/useClubSwitchFollow';
import ClubSwitchNotice from './ClubSwitchNotice';
import OfflineDeskBanner from './OfflineDeskBanner';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { searchTdaRules, formatRuleCitation } from '../../../lib/commander/tdaRules';
import {
  installDock, measureBottomBar, DOCK_GAP_PX, DOCK_LEFT_PX, collapsedRect, findCoveredControl,
} from '../../../lib/commander/quickJumpDock';

const RulebookLookupModal = dynamic(
  () => import('../ops/RulebookLookupModal'),
  { ssr: false }
);
const ConflictResolutionDrawer = dynamic(
  () => import('../ConflictResolutionDrawer'),
  { ssr: false }
);
const ScanResultHud = dynamic(
  () => import('../scanner/ScanResultHud'),
  { ssr: false }
);
import {
  currentClubOfflineActions,
  flushOfflineQueue,
  OFFLINE_QUEUE_EVENT,
} from '../../../lib/commander/offlineQueue';
import { queueOfflineCheckin } from '../../../lib/commander/offlineEnqueue';
import { warmOfflineDesk } from '../../../lib/commander/warmOfflineDesk';
import { UNDO_EVENT } from '../../../lib/commander/undoBus';
import {
  attachWindowHardwareWedge,
  HARDWARE_SCAN_EVENT,
  isBountyEnvelopeScan,
  isCustodyTicketScan,
  isDriverLicenseScan,
  isHardwareWedgeBurstActive,
  isHardwareWedgeIgnoredTarget,
  isMemberCardScan,
  isReceiptVerifyScan,
  isSatelliteVoucherScan,
  isSeatPlaqueScan,
  isSeatReadyPassScan,
  isStaffBadgeScan,
  isWorldHubProfileScan,
} from '../../../lib/commander/hardwareWedge';
import {
  clearMemoryScanCache,
  getCachedMemberScan,
  invalidateMemberScanCache,
  lookupOfflineMemberSnapshot,
  putCachedMemberScan,
  syncScanCacheScope,
} from '../../../lib/commander/scanCache';
import {
  evaluateMemberScanAlerts,
  playScanTone,
  recordScanTelemetry,
  stashPendingAamvaMember,
  stashPendingWorldHubProfile,
} from '../../../lib/commander/scanFeedback';
import { startFirstPartyVitalsObserver } from '../../../lib/commander/perfTelemetry';
import {
  isAudioMuted,
  toggleAudioMuted,
  playUrgentFloorCall,
  playSuccess,
} from '../../../lib/commander/soundEngine';
import {
  isSandboxMode,
  toggleSandboxMode,
  resolveSandboxScanFixture,
  SANDBOX_MODE_EVENT,
} from '../../../lib/commander/sandboxMode';
import { splitUrgentCalls } from '../../../lib/commander/floorCallAlert';
import { homeHostCanOpen, recordedHomeHost } from '../../../lib/home-games/hostScope';
import { tableDisplayName } from '../../../lib/commander/tableLabel';

export const COMMANDER_ROUTE_CATALOG = [
  // Floor & Waitlist Operations
  { label: 'Command Center Dashboard', href: '/commander/dashboard', group: 'Floor Operations', keywords: 'home main hub overview' },
  { label: 'Waitlist Desk', href: '/commander/waitlist/desk', group: 'Floor Operations', keywords: 'list queue call seat walkin' },
  { label: 'Tables & Games', href: '/commander/tables', group: 'Floor Operations', keywords: 'open game seats felt live' },
  { label: 'Floor Map', href: '/commander/floor', group: 'Floor Operations', keywords: 'layout visual room positions' },
  { label: 'Must-Move Games', href: '/commander/must-move', group: 'Floor Operations', keywords: 'feeder main game transfer' },
  { label: 'Floor Calls', href: '/commander/floor-calls', group: 'Floor Operations', keywords: 'brush chip runner security supervisor alert' },
  { label: 'Open New Game', href: '/commander/open-game', group: 'Floor Operations', keywords: 'start table stakes' },
  { label: 'Game Types', href: '/commander/game-types', group: 'Floor Operations', keywords: 'nlh plo mixed stakes config' },
  { label: 'Table Assignments', href: '/commander/table-assignments', group: 'Floor Operations', keywords: 'seat map' },
  { label: 'Dealer Rotation', href: '/commander/dealer-rotation', group: 'Floor Operations', keywords: 'push string downs breaks' },
  { label: 'Dealers Roster', href: '/commander/dealers', group: 'Floor Operations', keywords: 'staff dealer roster' },
  { label: 'Dealer Self-Service Portal', href: '/commander/dealer-portal', group: 'Floor Operations', keywords: 'my shifts swap tokes 4070 downs' },
  { label: 'Room Presets', href: '/commander/room-presets', group: 'Floor Operations', keywords: 'opening templates layouts' },

  // Cage, Members & Comps
  { label: 'Cashier & Cage', href: '/commander/cashier', group: 'Cage & Members', keywords: 'buyin cashout chips fill credit time' },
  { label: 'Members Directory', href: '/commander/members', group: 'Cage & Members', keywords: 'players cards profiles scan' },
  { label: 'Member Import', href: '/commander/member-import', group: 'Cage & Members', keywords: 'csv bulk upload' },
  { label: '1-Click Competitor Switchover', href: '/commander/switchover', group: 'Cage & Members', keywords: 'pokeratlas bravo casinotrack migrate balances exclusions' },
  { label: 'Membership Plans', href: '/commander/membership-plans', group: 'Cage & Members', keywords: 'daily monthly annual tiers' },
  { label: 'Time Billing', href: '/commander/time-billing', group: 'Cage & Members', keywords: 'seat timer hourly rake prepaid' },
  { label: 'Comps & Rewards', href: '/commander/comps', group: 'Cage & Members', keywords: 'points food free time balance' },
  { label: 'Responsible Gaming', href: '/commander/responsible-gaming', group: 'Cage & Members', keywords: 'self exclusion ban limits rg' },
  { label: 'Arena Ledger', href: '/commander/arena-ledger', group: 'Cage & Members', keywords: 'accounting journal drops' },
  { label: 'Player Reputation', href: '/commander/reputation', group: 'Cage & Members', keywords: 'notes conduct flags' },

  // Tournaments & Leagues
  { label: 'Tournament Manager', href: '/commander/tournaments', group: 'Tournaments', keywords: 'events mtt sng create' },
  { label: 'Tournament Controls', href: '/commander/tournament-controls', group: 'Tournaments', keywords: 'clock td live' },
  { label: 'Tournament Calendar', href: '/commander/tournament-maintenance', group: 'Tournaments', keywords: 'calendar schedule maintenance recurring' },
  { label: 'Tournament Clocks', href: '/commander/displays?filter=clock', group: 'Tournaments', keywords: 'clock setup themes blinds colors sounds presets screens' },
  { label: 'Tournament Leaderboards', href: '/commander/tournament-leaderboards', group: 'Tournaments', keywords: 'poy points standings' },
  { label: 'Leagues & Series', href: '/commander/leagues', group: 'Tournaments', keywords: 'season standings' },
  { label: 'Free Rolls', href: '/commander/freerolls', group: 'Tournaments', keywords: 'freeroll cash hours points qualifier templates' },
  { label: 'Tournament Settings & Templates', href: '/commander/tournament-settings', group: 'Tournaments', keywords: 'rules defaults receipts templates structures reusable' },
  { label: 'Corporate & Charity Events', href: '/commander/corporate-events', group: 'Tournaments', keywords: 'b2b 501c3 charity sponsor takeover invoice' },

  // Displays, Promotions & Comms
  { label: 'TV Displays Hub', href: '/commander/displays', group: 'Displays & Comms', keywords: 'screens monitors signage' },
  { label: 'Waitlist TV Display', href: '/commander/displays/waitlist', group: 'Displays & Comms', keywords: 'board tv screen' },
  { label: 'Tables TV Display', href: '/commander/displays/tables', group: 'Displays & Comms', keywords: 'live tables board obs' },
  { label: 'High Hands', href: '/commander/high-hands', group: 'Displays & Comms', keywords: 'jackpot bbj splash' },
  { label: 'Promotions', href: '/commander/promotions', group: 'Displays & Comms', keywords: 'bonuses specials' },
  { label: 'Announcements', href: '/commander/announcements', group: 'Displays & Comms', keywords: 'pa broadcast alerts' },
  { label: 'Notifications & SMS', href: '/commander/notifications', group: 'Displays & Comms', keywords: 'text push twilio' },
  { label: 'Print Station', href: '/commander/print-station', group: 'Displays & Comms', keywords: 'thermal receipts tickets w2g' },
  { label: 'QR Code & Check-In Poster', href: '/commander/qr-code', group: 'Displays & Comms', keywords: 'scan lobby kiosk' },
  { label: 'Table Vibes & Ratings', href: '/commander/table-vibes', group: 'Displays & Comms', keywords: 'atmosphere action pace' },
  { label: 'Table Tablets Manager', href: '/commander/table-tablets', group: 'Displays & Comms', keywords: 'ipads dealer screen' },
  { label: 'Streaming & RFID Overlay', href: '/commander/streaming', group: 'Displays & Comms', keywords: 'obs broadcast delay' },

  // Staff, Ops, Reports & Admin
  { label: 'Close Day & Reconciliation', href: '/commander/close-day', group: 'Operations & Reports', keywords: 'eod drop count shift close' },
  { label: 'Staff & Permissions', href: '/commander/staff', group: 'Operations & Reports', keywords: 'employees pins roles' },
  { label: 'Time Clock', href: '/commander/time-clock', group: 'Operations & Reports', keywords: 'punch in out breaks payroll' },
  { label: 'Staff Schedule', href: '/commander/schedule', group: 'Operations & Reports', keywords: 'shifts calendar' },
  { label: 'Shift Handoff', href: '/commander/shift-handoff', group: 'Operations & Reports', keywords: 'notes log passdown' },
  { label: 'Incident Log', href: '/commander/incidents', group: 'Operations & Reports', keywords: 'security disputes reports' },
  { label: 'Reports Hub', href: '/commander/reports', group: 'Operations & Reports', keywords: 'revenue daily analytics' },
  { label: 'Daily Summary Report', href: '/commander/reports/daily-summary', group: 'Operations & Reports', keywords: 'totals revenue drop' },
  { label: 'Tax & W-2G Compliance', href: '/commander/reports/tax-compliance', group: 'Operations & Reports', keywords: 'irs jackpot 1099' },
  { label: 'Loss Prevention & Title 31', href: '/commander/reports/loss-prevention', group: 'Operations & Reports', keywords: 'fincen ctr structuring counterfeit safe lockers payroll' },
  { label: 'Confidential FinCEN SAR Vault', href: '/commander/sar-vault', group: 'Operations & Reports', keywords: 'sar form 111 ofac sanctions confidential', allowedRoles: ['owner', 'manager'] },
  { label: 'Multi-Club Enterprise HQ', href: '/commander/enterprise', group: 'Operations & Reports', keywords: 'chain multi property rollup' },
  { label: 'Analytics & Insights', href: '/commander/analytics', group: 'Operations & Reports', keywords: 'charts trends traffic' },
  { label: 'Activity Audit Log', href: '/commander/activity', group: 'Operations & Reports', keywords: 'history events trail' },
  { label: 'Data Exports', href: '/commander/exports', group: 'Operations & Reports', keywords: 'csv download backup' },
  { label: 'Room Settings', href: '/commander/settings', group: 'Operations & Reports', keywords: 'timezone billing sms rules' },
  { label: 'System Info & Health', href: '/commander/system-info', group: 'Operations & Reports', keywords: 'diagnostics printers displays' },
  { label: 'Admin Portal', href: '/commander/admin', group: 'Operations & Reports', keywords: 'multi venue api keys' },
];

const QUICK_CALL_TYPES = [
  { id: 'floor_assistance', label: 'Floor Assist' },
  { id: 'chip_fill', label: 'Chip Fill' },
  { id: 'buyin', label: 'Buy-In / Cash' },
  { id: 'dealer_relief', label: 'Dealer Relief' },
  { id: 'security', label: 'Security' },
];

export const KEYBOARD_SHORTCUT_GROUPS = [
  {
    title: 'Global Commander Shortcuts',
    items: [
      { keys: 'Cmd / Ctrl + K', desc: 'Open Global Command Palette & Member Search' },
      { keys: 'Alt + Shift + T', desc: 'Toggle Light / Dark Mode Immediately' },
      { keys: '?', desc: 'Open Keyboard Shortcuts Cheat Sheet' },
      { keys: 'Esc', desc: 'Close Active Dialog Or Palette' },
    ],
  },
  {
    title: 'Waitlist Desk Shortcuts',
    items: [
      { keys: 'N', desc: 'Add Walk-In Player To Waitlist' },
      { keys: 'C', desc: 'Call Next Waiting Player' },
      { keys: '/', desc: 'Focus Waitlist Search Bar' },
    ],
  },
  {
    title: 'Cashier & Cage Shortcuts',
    items: [
      { keys: 'B', desc: 'Open Chip Buy-In Modal' },
      { keys: 'O', desc: 'Open Cash-Out / Chip Fill Modal' },
      { keys: 'T', desc: 'Open Add Seat Time Modal' },
      { keys: '/', desc: 'Open Quick Member Search' },
    ],
  },
  {
    title: 'Tables & Floor Shortcuts',
    items: [
      { keys: 'N', desc: 'Add New Table Or Bulk Provision' },
      { keys: '/', desc: 'Focus Table Search Bar' },
    ],
  },
];

export function isTypingTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return false;
}

export function filterRouteCatalog(catalog, query, staffRole, homeHost = false) {
  const q = String(query || '').trim().toLowerCase();
  const normRole = String(staffRole || '').trim().toLowerCase();
  return catalog.filter((item) => {
    if (Array.isArray(item.allowedRoles) && item.allowedRoles.length > 0 && !item.allowedRoles.includes(normRole)) {
      return false;
    }
    if (staffRole && !canRoleAccessRoute(staffRole, item.href)) return false;
    if (homeHost && !homeHostCanOpen(item.href)) return false;
    if (!q) return true;
    const hay = `${item.label} ${item.group} ${item.keywords || ''} ${item.href}`.toLowerCase();
    return q.split(/\s+/).every((tok) => hay.includes(tok));
  });
}

export function formatFreerollQuickLookupStatus(row) {
  if (!row || typeof row !== 'object') return 'Freeroll Progress';
  if (typeof row.status_summary === 'string' && row.status_summary.trim()) {
    return row.status_summary.trim();
  }
  const seatTable = row.seat_draw_table ?? row.table_number;
  const seatNum = row.seat_draw_seat ?? row.seat_number;
  if (row.is_qualified) {
    if (seatTable != null && seatNum != null) {
      return `Qualified · T${seatTable}-S${seatNum}`;
    }
    return row.tier_label ? `Qualified · ${row.tier_label}` : 'Qualified';
  }
  const qType = String(row.qualification_type || 'cash_hours').toLowerCase();
  if (qType === 'tournament_points') {
    const pts = Math.round(Number(row.points_earned) || 0);
    const target = Math.round(Number(row.threshold ?? row.qualification_threshold) || 0);
    const rawPtsRem = row.points_remaining ?? row.remaining;
    const hasExplicitPtsRem =
      rawPtsRem !== null && rawPtsRem !== undefined && rawPtsRem !== '' && Number.isFinite(Number(rawPtsRem));
    const rem = Math.max(0, hasExplicitPtsRem ? Math.round(Number(rawPtsRem)) : target - pts);
    return target > 0 ? `${pts}/${target} pts · ${rem} Pts To Qualify` : `${pts} Pts Logged`;
  }
  const hrs = Number(row.hours_logged) || 0;
  const liveHrs = Number(row.live_open_hours ?? row.live_session_hours ?? row.live_hours) || 0;
  const target = Number(row.threshold ?? row.qualification_threshold) || 0;
  const totalHrs = hrs + liveHrs;
  const rawRem = row.hours_remaining ?? row.remaining;
  const hasExplicitRem =
    rawRem !== null && rawRem !== undefined && rawRem !== '' && Number.isFinite(Number(rawRem));
  const rem = hasExplicitRem
    ? Math.max(0, Number(rawRem))
    : Math.max(0, Math.round((target - totalHrs) * 10) / 10);
  const liveSuffix = liveHrs > 0 ? ` (+${Number(liveHrs.toFixed(1))}h live)` : '';
  if (target > 0) {
    return `${Number(hrs.toFixed(1))}/${Number(target.toFixed(1))} hrs${liveSuffix} · ${Number(rem.toFixed(1))}h To Qualify`;
  }
  return `${Number(hrs.toFixed(1))} hrs${liveSuffix}`;
}

function formatAgeShort(iso) {
  if (!iso) return 'Now';
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  return `${Math.floor(min / 60)}h`;
}

function formatFloorCallDescription(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[CHIP_PREORDER]')) return trimmed;
  try {
    const payload = JSON.parse(trimmed.slice('[CHIP_PREORDER]'.length).trim());
    const parts = [];
    const total = Number(payload?.total_amount);
    if (Number.isFinite(total) && total > 0) parts.push(`$${total.toLocaleString()}`);
    if (payload?.player_name) parts.push(String(payload.player_name));
    if (payload?.seat_number != null) parts.push(`Seat ${payload.seat_number}`);
    if (payload?.stage && payload.stage !== 'requested') parts.push(String(payload.stage));
    const summary = parts.length ? `Chip Pre-Order: ${parts.join(' · ')}` : 'Chip Pre-Order';
    return payload?.notes ? `${summary} - ${payload.notes}` : summary;
  } catch {
    return 'Chip Pre-Order';
  }
}

export default function CommanderPowerHost() {
  const router = useRouter();
  useEffect(() => {
    const context = raw => {
      try {
        const staff = JSON.parse(raw);
        return JSON.stringify([String(staff.venue_id), staff.user_id, staff.id, staff.role]);
      } catch { return null; }
    };
    let previous = context(localStorage.getItem('commander_staff'));
    const onStaffChange = event => {
      if (event.type === 'storage' && event.key !== null && event.key !== 'commander_staff') return;
      const next = context(localStorage.getItem('commander_staff'));
      // A floor page follows a club switch in place (useClubSwitchFollow below
      // reloads it for the new club); a sign-out or a different staff member
      // at the same club still leaves.
      if (previous && next && isFloorRoute(window.location.pathname)
        && JSON.parse(previous)[0] !== JSON.parse(next)[0]) { previous = next; return; }
      if (previous && previous !== next && (!next || window.location.pathname !== '/commander/dashboard')) {
        window.location.replace(next ? '/commander/dashboard' : '/commander/login');
      }
      previous = next;
    };
    window.addEventListener('storage', onStaffChange);
    window.addEventListener('commander:staff-session-refreshed', onStaffChange);
    return () => {
      window.removeEventListener('storage', onStaffChange);
      window.removeEventListener('commander:staff-session-refreshed', onStaffChange);
    };
  }, []);
  // The venue a floor route was opened for; the hook reloads the route when
  // another tab switches the club and shows "Switched To <Club>".
  const [floorVenue, setFloorVenue] = useState(null);
  useEffect(() => {
    if (!isFloorRoute(router.pathname)) { setFloorVenue(null); return; }
    try { setFloorVenue(JSON.parse(localStorage.getItem('commander_staff') || 'null')?.venue_id ?? null); } catch { setFloorVenue(null); }
  }, [router.pathname]);
  const clubSwitch = useClubSwitchFollow(floorVenue);
  const [staff, setStaff] = useState(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [rulebookOpen, setRulebookOpen] = useState(false);
  const [rulebookQuery, setRulebookQuery] = useState('');
  const [rulebookRuleId, setRulebookRuleId] = useState('');
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [muted, setMuted] = useState(false);
  const [highContrast, setHighContrast] = useState(false);
  const [effectiveTheme, setEffectiveTheme] = useState('dark');
  const [tabletKioskLocked, setTabletKioskLocked] = useState(false);

  useEffect(() => {
    const syncTabletLock = () => {
      try {
        const rawLock = localStorage.getItem('tablet_locked_table');
        const parsedLock = rawLock ? JSON.parse(rawLock) : null;
        const staffRaw = localStorage.getItem('commander_staff');
        const parsedStaff = staffRaw ? JSON.parse(staffRaw) : null;
        const activeVenue = parsedStaff?.venue_id;
        const locked = Boolean(
          parsedLock?.table_number
          && activeVenue != null
          && String(parsedLock.venue_id) === String(activeVenue)
        );
        setTabletKioskLocked(locked);
        if (locked && typeof window !== 'undefined' && window.location.pathname !== '/commander/table-tablets') {
          router.replace('/commander/table-tablets').catch(() => {});
        }
      } catch {
        setTabletKioskLocked(false);
      }
    };
    syncTabletLock();
    window.addEventListener('commander:tablet-lock-change', syncTabletLock);
    window.addEventListener('storage', syncTabletLock);
    return () => {
      window.removeEventListener('commander:tablet-lock-change', syncTabletLock);
      window.removeEventListener('storage', syncTabletLock);
    };
  }, [router]);

  useEffect(() => {
    const syncThemeState = () => {
      try {
        setEffectiveTheme(document.documentElement.dataset.sdTheme === 'light' ? 'light' : 'dark');
      } catch { /* ignore */ }
    };
    syncThemeState();
    window.addEventListener('commander:theme-change', syncThemeState);
    window.addEventListener('storage', syncThemeState);
    return () => {
      window.removeEventListener('commander:theme-change', syncThemeState);
      window.removeEventListener('storage', syncThemeState);
    };
  }, []);

  // Restore Bright-Room High-Contrast Floor/TV preference pre-paint (backed by public/commander-boot.js on hard loads).
  useIsomorphicLayoutEffect(() => {
    try {
      const saved = localStorage.getItem('cmd_high_contrast') === '1';
      setHighContrast(saved);
      if (saved) document.documentElement.dataset.sdContrast = 'high';
      else delete document.documentElement.dataset.sdContrast;
    } catch { /* storage unavailable */ }
  }, []);

  const handleToggleHighContrast = useCallback(() => {
    setHighContrast((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('cmd_high_contrast', next ? '1' : '0');
      } catch { /* ignore */ }
      if (next) document.documentElement.dataset.sdContrast = 'high';
      else delete document.documentElement.dataset.sdContrast;
      return next;
    });
  }, []);

  const handleSetThemeMode = useCallback((mode) => {
    import('@smarter-poker/commander-shared/lib/commander/themeMode')
      .then((m) => {
        m.triggerThemeTransition();
        if (mode === 'reset') {
          m.clearStoredThemeOverride();
          const applied = m.syncCurrentDocumentTheme();
          setEffectiveTheme(applied);
          setPaletteOpen(false);
          setBannerToast({
            type: 'success',
            text: `Reset To Room Default (${applied === 'light' ? 'Light' : 'Dark'})`,
          });
          return;
        }
        if (mode === 'night_dim') {
          const nextDim = !m.readNightDim();
          m.writeNightDim(nextDim);
          const applied = m.syncCurrentDocumentTheme();
          setEffectiveTheme(applied);
          setPaletteOpen(false);
          setBannerToast({
            type: 'success',
            text: nextDim ? 'Overnight Low-Glare Night Shift Enabled' : 'Overnight Low-Glare Night Shift Disabled',
          });
          return;
        }
        if (mode === 'high_contrast') {
          handleToggleHighContrast();
          setPaletteOpen(false);
          return;
        }
        m.writeStoredThemeMode(mode);
        const applied = m.syncCurrentDocumentTheme();
        setEffectiveTheme(applied);
        setPaletteOpen(false);
        setBannerToast({
          type: 'success',
          text: mode === 'auto' ? `Theme Set To Auto (${applied === 'light' ? 'Light' : 'Dark'})` : `Switched To ${mode === 'light' ? 'Light' : 'Dark'} Mode`,
        });
      })
      .catch(() => {});
  }, [handleToggleHighContrast]);

  const handleQuickToggleTheme = useCallback(() => {
    const next = effectiveTheme === 'light' ? 'dark' : 'light';
    import('@smarter-poker/commander-shared/lib/commander/themeMode')
      .then(({ triggerThemeTransition, writeStoredThemeMode, syncCurrentDocumentTheme }) => {
        triggerThemeTransition();
        writeStoredThemeMode(next);
        const applied = syncCurrentDocumentTheme();
        setEffectiveTheme(applied);
      })
      .catch(() => {});
  }, [effectiveTheme]);
  const [sandboxActive, setSandboxActive] = useState(false);

  // Live palette data (fetched only when palette opens)
  const [memberResults, setMemberResults] = useState([]);
  const [freerollResults, setFreerollResults] = useState([]);
  const [memberSearchNotice, setMemberSearchNotice] = useState('');
  const [memberSearching, setMemberSearching] = useState(false);
  const [liveTables, setLiveTables] = useState([]);
  const [callTableNum, setCallTableNum] = useState('');
  const [dispatchingCall, setDispatchingCall] = useState('');
  const [bannerToast, setBannerToast] = useState(null);

  // Keep the floating toolbar off page content: reserve the bottom strip of
  // every page and lift above a page's own bottom bar (see quickJumpDock.js).
  const [bottomBar, setBottomBar] = useState(0);
  useEffect(() => {
    if (tabletKioskLocked) {
      setBottomBar(0);
      return undefined;
    }
    const dock = installDock(document);
    let last = -1;
    const check = () => {
      const h = measureBottomBar(document, window);
      if (h !== last) {
        last = h;
        dock.update(h);
        setBottomBar(h);
      }
    };
    check();
    const timer = setInterval(check, 1000);
    window.addEventListener('resize', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('resize', check);
      dock.remove();
    };
  }, [tabletKioskLocked]);
  const dockBottom = { bottom: `${DOCK_GAP_PX + bottomBar}px` };

  // The toolbar rests as one small button and opens on hover, focus or a
  // first tap. While resting it steps aside whenever a page control lies
  // under it, so it never covers a button, link or field (quickJumpDock.js).
  const [dockOpen, setDockOpen] = useState(false);
  const [dockYield, setDockYield] = useState(false);
  const dockRef = useRef(null);
  useEffect(() => {
    if (dockOpen) {
      setDockYield(false);
      return undefined;
    }
    let frame = 0;
    const check = () => {
      frame = 0;
      const rect = collapsedRect(window.innerHeight, DOCK_GAP_PX + bottomBar);
      setDockYield(Boolean(findCoveredControl(document, rect, window)));
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(check);
    };
    check();
    const timer = setInterval(schedule, 700);
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      clearInterval(timer);
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
    };
  }, [dockOpen, bottomBar, router.asPath]);
  const closeDockOnBlur = (e) => {
    if (dockRef.current && !dockRef.current.contains(e.relatedTarget)) setDockOpen(false);
  };

  // Global urgent floor calls pill
  const [urgentCalls, setUrgentCalls] = useState([]);
  const [ackingId, setAckingId] = useState(null);
  // A new floor call shows its full card; after ninety seconds it folds into
  // a small count so it stops covering the screen (see floorCallAlert.js).
  const [alertClock, setAlertClock] = useState(0);
  useEffect(() => {
    setAlertClock(Date.now());
    if (urgentCalls.length === 0) return undefined;
    const timer = setInterval(() => setAlertClock(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [urgentCalls]);
  const urgentSplit = splitUrgentCalls(urgentCalls, alertClock || Date.now());
  const seenUrgentIdsRef = useRef(new Set());
  const inputRef = useRef(null);

  // Live Offline / Reconnect status & queued action sync
  const [isOnline, setIsOnline] = useState(true);
  const [offlineRows, setOfflineRows] = useState([]);
  const flushRef = useRef(null);
  const [reconnectToast, setReconnectToast] = useState(null);

  // Universal 15-second Undo Mis-Tap Toast + Hardware Wedge Scan Banner
  const [undoToast, setUndoToast] = useState(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [wedgeScan, setWedgeScan] = useState(null);
  const [scanHud, setScanHud] = useState(null);
  const [windowFocused, setWindowFocused] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncFocus = () => {
      const hasFocus = typeof document !== 'undefined' && typeof document.hasFocus === 'function'
        ? document.hasFocus() && document.visibilityState !== 'hidden'
        : true;
      setWindowFocused(hasFocus);
    };
    const onBlur = () => setWindowFocused(false);
    syncFocus();
    window.addEventListener('focus', syncFocus);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', syncFocus);
    return () => {
      window.removeEventListener('focus', syncFocus);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', syncFocus);
    };
  }, []);

  const venueId = staff?.venue_id || null;
  const staffRole = staff?.role || 'staff';
  // Re-read when the palette opens: the plan is recorded after sign-in.
  const homeHost = useMemo(() => {
    if (typeof window === 'undefined') return false;
    try { return recordedHomeHost(staff, localStorage.getItem('commander_subscription')); } catch { return false; }
  }, [staff, paletteOpen]);
  const canClaimCalls = Boolean(staff?.role && canRoleAccessRoute(staff.role, '/commander/floor-calls'));
  const onFloorCallsPage = router.pathname === '/commander/floor-calls';

  // Read staff session safely (never triggers redirects)
  const syncStaffFromStorage = useCallback(() => {
    try {
      const raw = getStaffSession();
      if (!raw) {
        setStaff(null);
        return;
      }
      const parsed = JSON.parse(raw);
      if (parsed && parsed.venue_id) {
        setStaff(parsed);
      } else {
        setStaff(null);
      }
    } catch {
      setStaff(null);
    }
  }, []);

  useEffect(() => {
    syncStaffFromStorage();
    setMuted(isAudioMuted());
    setSandboxActive(isSandboxMode());
    const onMute = (e) => setMuted(Boolean(e?.detail?.muted));
    const onSandboxChange = (e) => setSandboxActive(Boolean(e?.detail?.enabled));
    window.addEventListener('commander-audio-mute-change', onMute);
    window.addEventListener(SANDBOX_MODE_EVENT, onSandboxChange);
    window.addEventListener('storage', syncStaffFromStorage);
    return () => {
      window.removeEventListener('commander-audio-mute-change', onMute);
      window.removeEventListener(SANDBOX_MODE_EVENT, onSandboxChange);
      window.removeEventListener('storage', syncStaffFromStorage);
    };
  }, [syncStaffFromStorage, router.pathname]);

  useEffect(() => {
    if (!bannerToast) return undefined;
    const t = setTimeout(() => setBannerToast(null), 3200);
    return () => clearTimeout(t);
  }, [bannerToast]);

  useEffect(() => {
    if (!reconnectToast) return undefined;
    const t = setTimeout(() => setReconnectToast(null), 4000);
    return () => clearTimeout(t);
  }, [reconnectToast]);

  // Monitor browser online/offline state and auto-flush queued mutations (both IDB + localStorage) on reconnect
  useEffect(() => {
    let active = true;
    let rows = [];
    const syncQueueCount = async () => {
      try {
        const actions = await currentClubOfflineActions();
        rows = actions.filter(row => row.outcome === 'Pending' || row.attention);
      } catch {
        rows = [];
      }
      if (active) setOfflineRows(rows);
    };

    const attemptFlush = async () => {
      try {
        const { flushed } = await flushOfflineQueue(commanderFetch);
        if (!active) return;
        await syncQueueCount();
        if (flushed > 0) {
          playSuccess();
          setReconnectToast(
            rows.some(row => row.attention)
              ? `Synced ${flushed} Queued ${flushed === 1 ? 'Change' : 'Changes'} - Some Need Attention`
              : `Synced: ${flushed} Queued ${flushed === 1 ? 'Change' : 'Changes'} Saved`
          );
        }
      } catch {
        if (active) syncQueueCount();
      }
    };

    const handleOffline = () => {
      if (!active) return;
      setIsOnline(false);
      setReconnectToast(null);
      syncQueueCount();
    };

    const handleOnline = () => {
      if (!active) return;
      setIsOnline(true);
      attemptFlush();
    };

    flushRef.current = attemptFlush;
    if (typeof navigator !== 'undefined') {
      const currentlyOnline = navigator.onLine !== false;
      setIsOnline(currentlyOnline);
      if (currentlyOnline) {
        attemptFlush();
      } else {
        syncQueueCount();
      }
    } else {
      syncQueueCount();
    }

    // The room's Wi-Fi can stay up while its internet is down: the browser then
    // never reports a reconnect, so waiting entries are tried again on a timer.
    // Entries waiting for a sign-in are not.
    const retry = setInterval(() => {
      if (navigator.onLine !== false && rows.some(row => row.outcome === 'Pending' && !row.hold)) attemptFlush();
    }, 30000);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener(OFFLINE_QUEUE_EVENT, syncQueueCount);
    window.addEventListener('storage', syncQueueCount);

    return () => {
      active = false;
      clearInterval(retry);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener(OFFLINE_QUEUE_EVENT, syncQueueCount);
      window.removeEventListener('storage', syncQueueCount);
    };
  }, []);

  useEffect(() => warmOfflineDesk(router.pathname), [router.pathname]);

  // First-Party Web Vitals Observer (LCP / CLS / TTFB - zero external telemetry)
  useEffect(() => {
    const stopObserver = startFirstPartyVitalsObserver();
    return () => {
      if (typeof stopObserver === 'function') stopObserver();
    };
  }, []);

  // Universal 15-Second Undo Mis-Tap Toast Listener
  useEffect(() => {
    const onUndoEvent = (e) => {
      const detail = e?.detail;
      if (!detail || typeof detail.onUndo !== 'function') return;
      setUndoBusy(false);
      setUndoToast(detail);
    };
    window.addEventListener(UNDO_EVENT, onUndoEvent);
    return () => window.removeEventListener(UNDO_EVENT, onUndoEvent);
  }, []);

  useEffect(() => {
    if (!undoToast) return undefined;
    const remaining = Math.max(1000, (undoToast.expiresAt || Date.now() + 15000) - Date.now());
    const t = setTimeout(() => setUndoToast(null), remaining);
    return () => clearTimeout(t);
  }, [undoToast]);

  // Keep shift-scoped LRU scan cache & offline emergency snapshot partitioned by (venueId, staffId)
  useEffect(() => {
    const staffId = staff?.id || staff?.user_id || '';
    syncScanCacheScope(venueId, staffId);
  }, [venueId, staff?.id, staff?.user_id]);

  // Invalidate in-memory LRU member scan cache whenever any tab modifies members
  useEffect(() => {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return undefined;
    let ch = null;
    try {
      ch = new BroadcastChannel('commander_sync');
      ch.onmessage = (ev) => {
        const entity = ev?.data?.entity || ev?.data?.type || '';
        if (entity === 'members' || entity === 'all') {
          clearMemoryScanCache();
        }
      };
    } catch { /* ignore */ }
    return () => { try { ch?.close(); } catch { /* ignore */ } };
  }, []);

  // Global Scan-Anywhere Hardware Wedge Listener (Bluetooth HID / Socket Mobile S740 / USB / MagStripe / AAMVA)
  const HARD_STOP_ALERT_CODES = useRef(new Set(['BANNED', 'MEMBER_BANNED', 'SELF_EXCLUDED', 'CARD_VELOCITY_LOCKED', 'STATION_VELOCITY_LOCKED']));
  const isHardStopHud = (hudObj) => Boolean(
    hudObj && (
      hudObj.hardStop
      || (Array.isArray(hudObj.alerts) && hudObj.alerts.some((a) => HARD_STOP_ALERT_CODES.current.has(a?.code)))
    )
  );
  const hardStopActiveRef = useRef(false);
  hardStopActiveRef.current = isHardStopHud(scanHud);

  const routerRef = useRef(router);
  routerRef.current = router;
  useEffect(() => {
    if (!venueId || tabletKioskLocked) return undefined;
    let active = true;

    const showMemberHud = (scannedMember, actionText, extraHud = {}) => {
      const fullName = `${scannedMember.first_name || ''} ${scannedMember.last_name || ''}`.trim() || 'Member';
      const baseAlerts = evaluateMemberScanAlerts(scannedMember);
      const alerts = Array.isArray(extraHud.extraAlerts)
        ? [...extraHud.extraAlerts, ...baseAlerts]
        : baseAlerts;
      const hasMtl = alerts.some((a) => (
        a.code === 'MTL_WARNING'
        || a.code === 'ID_EXPIRED'
        || a.code === 'TITLE31_APPROACHING_MTL'
        || a.code === 'TITLE31_APPROACHING_CTR'
      ));
      const hasHardDanger = alerts.some((a) => a.severity === 'danger' && a.code !== 'TITLE31_APPROACHING_CTR');
      const hasWarn = alerts.some((a) => a.severity === 'warn');
      const hasVip = alerts.some((a) => a.code === 'VIP');
      playScanTone(hasHardDanger ? 'error' : hasMtl ? 'mtl_warning' : hasWarn ? 'alert' : hasVip ? 'vip' : 'success');
      setScanHud({
        tone: hasHardDanger ? 'error' : 'success',
        hardStop: alerts.some((a) => HARD_STOP_ALERT_CODES.current.has(a?.code)),
        title: fullName,
        subtitle: actionText,
        member: scannedMember,
        alerts,
        ...(extraHud.offlineSnapshot ? { offlineSnapshot: true } : {}),
        ...(extraHud.cachedAt ? { cachedAt: extraHud.cachedAt } : {}),
      });
      return { fullName, alerts };
    };

    const resolveDriverLicenseScan = async (parsed) => {
      try {
        const { parseAamva } = await import('../../../../vendor/commander-shared/src/lib/idscan/aamva.mjs');
        const record = parseAamva(parsed.raw);
        if (!active || !record?.ok || !record.fields) return false;
        const fields = record.fields;
        const match = await identifyScannedMember(venueId, fields);
        if (!active) return true;
        if (match) {
          setPaletteOpen(false);
          setShortcutsOpen(false);
          setRulebookOpen(false);
          const { fullName } = showMemberHud({ ...match, id_expiry: fields.id_expiry }, 'Driver License Matched - Opening Profile');
          recordScanTelemetry({
            venueId,
            eventType: 'id_scan',
            message: `ID Scan Matched: ${fullName}`,
            detail: routerRef.current.pathname,
            memberId: match.id,
            metadata: { kind: parsed.kind, source: 's740_wedge', avg_interkey_ms: parsed.stats?.avgInterKeyMs ?? null },
          });
          routerRef.current.push(`/commander/members/${encodeURIComponent(match.id)}`);
          return true;
        }
        // Walk-in player not in directory -> pre-fill Add Member modal
        if (!stashPendingAamvaMember(fields, staff)) throw new Error(ID_LOOKUP_FAILED);
        playScanTone('success');
        const scannedName = `${fields.first_name || ''} ${fields.last_name || ''}`.trim() || 'New Player';
        setScanHud({
          tone: 'success',
          title: scannedName,
          subtitle: 'New Walk-In Driver License - Opening Registration Form',
          alerts: [],
        });
        recordScanTelemetry({
          venueId,
          eventType: 'id_scan_walkin',
          message: `Walk-In ID Scanned: ${scannedName}`,
          detail: routerRef.current.pathname,
          metadata: { kind: parsed.kind, source: 's740_wedge', avg_interkey_ms: parsed.stats?.avgInterKeyMs ?? null },
        });
        routerRef.current.push('/commander/members?add_from_id=1');
        return true;
      } catch (err) {
        if (active) {
          playScanTone('error');
          setScanHud({ tone: 'error', title: 'ID Lookup', subtitle: err?.message || ID_LOOKUP_FAILED, alerts: [] });
        }
        return true;
      }
    };

    const resolveAndSnapToMember = async (parsed) => {
      const code = parsed.code || parsed.raw;
      if (!code) return;
      // Instant warm-cache HUD preview when scanning a recently seen active member on shift
      const warmMember = getCachedMemberScan(venueId, code);
      if (warmMember && !warmMember.is_banned && !warmMember.self_excluded && typeof navigator !== 'undefined' && navigator.onLine !== false) {
        setScanHud({
          tone: 'success',
          title: `${warmMember.first_name || ''} ${warmMember.last_name || ''}`.trim() || 'Member',
          subtitle: 'Verifying Live Status...',
          member: warmMember,
          alerts: evaluateMemberScanAlerts(warmMember),
          cachedAt: warmMember.cached_at,
        });
      }
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
        });
        const json = await res.json().catch(() => null);
        if (!active) return;
        const scannedMember = apiData(json).member;
        if (res.ok && json?.success && scannedMember?.id) {
          putCachedMemberScan(venueId, code, scannedMember);
          setPaletteOpen(false);
          setShortcutsOpen(false);
          setRulebookOpen(false);
          const { fullName, alerts } = showMemberHud(scannedMember, 'Opening Member Profile');
          recordScanTelemetry({
            venueId,
            eventType: 'qr_scan',
            message: `QR Scan: ${fullName}`,
            detail: routerRef.current.pathname,
            memberId: scannedMember.id,
            metadata: {
              kind: parsed.kind,
              alerts: alerts.map((a) => a.code),
              avg_interkey_ms: parsed.stats?.avgInterKeyMs ?? null,
            },
          });
          routerRef.current.push(`/commander/members/${encodeURIComponent(scannedMember.id)}`);
          return;
        }
        const errMsg =
          (typeof json?.error === 'string' && json.error.trim()) ||
          (json?.error && typeof json.error.message === 'string' && json.error.message.trim()) ||
          (typeof json?.message === 'string' && json.message.trim()) ||
          '';
        if (res.status === 403 || (res.status === 409 && String(json?.code || '').toUpperCase() === 'CARD_REPLACED')) {
          invalidateMemberScanCache(venueId, { rawCode: code, memberId: scannedMember?.id });
          playScanTone('error');
          const errCode = String(json?.code || '').toUpperCase();
          const isRevoked = errCode === 'CARD_REVOKED' || errCode === 'CARD_REPLACED';
          const isExpiredMobile = errCode === 'MOBILE_PASS_EXPIRED';
          const isInvalidMobile = errCode === 'INVALID_MOBILE_PASS';
          const isOtherVenue = errCode === 'CARD_OTHER_VENUE';
          const isBanned = errCode === 'MEMBER_BANNED';
          const isSelfExcluded = errCode === 'SELF_EXCLUDED';
          const isSuspended = errCode === 'MEMBER_SUSPENDED';
          const isPaymentReq = errCode === 'MEMBERSHIP_PAYMENT_REQUIRED';
          const msg = errMsg || 'Card Belongs To A Different Club Or Member Is Restricted';
          const blockedTitle = isRevoked
            ? 'Revoked / Lost Card'
            : isExpiredMobile
              ? 'Mobile Pass Expired'
              : isInvalidMobile
                ? 'Invalid Mobile Pass'
                : isOtherVenue
                  ? 'Different Club Card'
                  : isBanned
                    ? 'Banned Member'
                    : isSelfExcluded
                      ? 'Self-Excluded Member'
                      : isSuspended
                        ? 'Membership Suspended'
                        : isPaymentReq
                          ? 'Membership Payment Required'
                          : 'Member Access Blocked';
          const badgeLabel = isRevoked
            ? 'Card Revoked'
            : isExpiredMobile
              ? 'Refresh Phone Pass'
              : isInvalidMobile
                ? 'Signature Invalid'
                : isOtherVenue
                  ? 'Other Club'
                  : isBanned
                    ? 'Banned'
                    : isSelfExcluded
                      ? 'Self-Excluded'
                      : isSuspended
                        ? 'Suspended'
                        : isPaymentReq
                          ? 'Payment Required'
                          : 'Compliance Block';
          const isHardStopBlock = errCode === 'MEMBER_BANNED' || errCode === 'SELF_EXCLUDED';
          setScanHud({
            tone: 'error',
            hardStop: isHardStopBlock,
            member: scannedMember || null,
            title: blockedTitle,
            subtitle: msg,
            alerts: [{
              code: errCode || 'RESTRICTED',
              severity: 'danger',
              label: badgeLabel,
            }],
            ...(scannedMember?.id ? {
              actionLabel: 'View Member',
              actionHref: `/commander/members/${encodeURIComponent(scannedMember.id)}`,
            } : {}),
          });
          recordScanTelemetry({
            venueId,
            eventType: 'qr_scan_blocked',
            message: isRevoked ? 'Blocked Revoked Lost Card Scan' : `Blocked Scan: ${blockedTitle}`,
            detail: msg,
            memberId: scannedMember?.id || null,
            metadata: {
              kind: parsed.kind,
              code: errCode || null,
              status: 403,
              avg_interkey_ms: parsed.stats?.avgInterKeyMs ?? null,
            },
          });
          return;
        }
        if (res.status === 423) {
          playScanTone('error');
          setScanHud({
            tone: 'error',
            hardStop: true,
            title: 'Velocity Anomaly Auto-Lock',
            subtitle: errMsg || 'Rapid Scan Burst Locked - Manager Badge Or PIN Override Required',
            alerts: [{ code: json?.code || 'CARD_VELOCITY_LOCKED', severity: 'danger', label: 'Velocity Auto-Lock' }],
          });
          return;
        }
        if (res.status === 503) {
          playScanTone('error');
          setScanHud({
            tone: 'error',
            title: 'Compliance Check Unavailable',
            subtitle: errMsg || 'Could Not Verify Compliance Status. Please Try Again.',
            alerts: [{ code: 'SERVICE_UNAVAILABLE', severity: 'danger', label: 'Retry Scan' }],
          });
          return;
        }
        if (res.status === 409) {
          playScanTone('error');
          setScanHud({
            tone: 'error',
            title: 'Duplicate Card Match',
            subtitle: errMsg || 'Multiple Records Matched This Card Code',
            alerts: [{ code: 'AMBIGUOUS_CARD', severity: 'warn', label: 'Duplicate Match' }],
          });
          return;
        }
        if (parsed.kind === 'member_card') {
          if (/^SP-/i.test(code)) {
            const fallbackHandled = await resolveWorldHubProfileScan({
              ...parsed,
              profileRef: code.replace(/^SP-/i, '').trim(),
            });
            if (fallbackHandled) return;
          }
          playScanTone('error');
          setScanHud({ tone: 'error', title: 'Member Card Not Found', subtitle: errMsg || 'Member Card Not Found At This Club', alerts: [] });
          return;
        }
      } catch {
        if (!active) return;
        // Offline / ISP-outage emergency fallback: inspect shift-scoped short-TTL snapshot
        // and queue an idempotent member_checkin into IndexedDB for automatic replay on reconnect.
        const snap = await lookupOfflineMemberSnapshot(venueId, code);
        if (active && snap?.member) {
          if (snap.member.is_banned || snap.member.self_excluded) {
            const blockCode = snap.member.self_excluded ? 'SELF_EXCLUDED' : 'MEMBER_BANNED';
            playScanTone('error');
            setScanHud({
              tone: 'error',
              hardStop: true,
              member: snap.member,
              title: snap.member.self_excluded ? 'Self-Excluded (Offline Cache)' : 'Member Banned (Offline Cache)',
              subtitle: 'Check-In Refused Offline - Do Not Seat Or Admit',
              alerts: [{ code: blockCode, severity: 'danger', label: snap.member.self_excluded ? 'Self-Excluded' : 'Banned' }],
            });
            return;
          }
          let saved = { ok: false, error: 'This Check-In Could Not Be Saved Offline' };
          if (snap.member.id) {
            try {
              saved = await queueOfflineCheckin(snap.member);
            } catch { /* reported below as not saved */ }
          }
          if (!saved.ok) {
            playScanTone('error');
            setScanHud({ tone: 'error', title: 'Check-In Not Saved', subtitle: saved.error, member: snap.member, alerts: [] });
            return;
          }
          const minsAgo = Math.max(0, Math.round((Date.now() - (snap.cached_at || Date.now())) / 60000));
          const ageLabel = minsAgo < 1 ? 'Just Now' : `${minsAgo}m Ago`;
          showMemberHud(
            snap.member,
            `Offline Check-In Queued (Snapshot ${ageLabel}) - Auto-Syncs When Online`,
            {
              offlineSnapshot: true,
              cachedAt: snap.cached_at,
              extraAlerts: [{
                code: 'OFFLINE_SNAPSHOT',
                severity: 'warn',
                label: 'Queued Offline',
              }],
            },
          );
          return;
        }
      }
      if (parsed.lookupQuery) {
        setQuery(parsed.lookupQuery);
        setPaletteOpen(true);
      }
    };

    const resolveReceiptVerifyScan = async (parsed) => {
      const token = parsed.token;
      if (!token) return;
      try {
        const res = await fetch(`/api/commander/public/verify-receipt?t=${encodeURIComponent(token)}`, { cache: 'no-store' });
        const json = await res.json().catch(() => null);
        if (!active) return;
        const d = apiData(json);
        if (!res.ok || json?.success === false) {
          playScanTone('error');
          const receiptErr =
            (typeof json?.error === 'string' && json.error.trim()) ||
            (json?.error && typeof json.error.message === 'string' && json.error.message.trim()) ||
            'Receipt Signature Could Not Be Verified';
          setScanHud({
            tone: 'error',
            title: res.status === 503 ? 'Receipt Verification Unavailable' : 'Invalid Or Tampered Receipt',
            subtitle: receiptErr,
            alerts: [{ code: 'RECEIPT_INVALID', severity: 'danger', label: res.status === 503 ? 'Service Unavailable' : 'Tamper Alert' }],
            actionLabel: 'Open Receipt Verifier',
            actionHref: `/commander/verify-receipt?t=${encodeURIComponent(token)}`,
          });
          return;
        }
        const authentic = Boolean(d.authentic);
        const voided = Boolean(d.voided);
        const notFound = !authentic && !voided && d.status === 'not_found';
        const amtText = Number.isFinite(Number(d.amount)) ? `$${Number(d.amount).toFixed(2)}` : '';
        const sourceHref = d.kind === 'comp'
          ? '/commander/comps'
          : d.kind === 'hh'
            ? '/commander/high-hands'
            : '/commander/promotions';
        const sourceLabel = d.kind === 'comp'
          ? 'Open Comps'
          : d.kind === 'hh'
            ? 'Open High Hands'
            : 'Open Promotions';
        playScanTone(authentic ? 'success' : 'error');
        setScanHud({
          tone: authentic ? 'success' : 'error',
          title: authentic
            ? `Authentic Receipt ${amtText}`.trim()
            : voided
              ? `Voided Receipt ${amtText}`.trim()
              : notFound
                ? `Receipt Not Found ${amtText}`.trim()
                : `Receipt Flagged ${amtText}`.trim(),
          subtitle: [d.receipt_label, d.recipient_masked, d.audit_chain_seq != null ? `Audit #${d.audit_chain_seq}` : ''].filter(Boolean).join(' · '),
          alerts: [
            {
              code: authentic ? 'RECEIPT_AUTHENTIC' : voided ? 'RECEIPT_VOIDED' : notFound ? 'RECEIPT_NOT_FOUND' : 'RECEIPT_MISMATCH',
              severity: authentic ? 'info' : 'danger',
              label: authentic ? 'Signature Valid' : voided ? 'Voided' : notFound ? 'Not Found' : 'Mismatch',
            },
          ],
          actionLabel: 'Open Full Receipt Audit',
          actionHref: `/commander/verify-receipt?t=${encodeURIComponent(token)}`,
          secondaryActionLabel: sourceLabel,
          secondaryHref: sourceHref,
        });
        recordScanTelemetry({
          venueId,
          eventType: 'receipt_qr_verify',
          message: `Verified Receipt QR (${d.kind || 'unknown'}): ${authentic ? 'Authentic' : voided ? 'Voided' : notFound ? 'Not Found' : 'Flagged'}`,
          detail: routerRef.current.pathname,
          metadata: {
            kind: d.kind || null,
            authentic,
            voided,
            amount: d.amount ?? null,
            avg_interkey_ms: parsed.stats?.avgInterKeyMs ?? null,
          },
        });
      } catch {
        if (!active) return;
        playScanTone('error');
        setScanHud({
          tone: 'error',
          title: 'Receipt Verification Offline',
          subtitle: 'Could Not Reach Verification Service',
          alerts: [],
        });
      }
    };

    const resolveSatelliteVoucherScan = async (parsed) => {
      const token = parsed.token || parsed.code || parsed.raw;
      if (!token) return;
      try {
        const res = await commanderFetch(
          `/api/commander/tournaments/satellite-voucher?token=${encodeURIComponent(token)}&venue_id=${encodeURIComponent(venueId)}`
        );
        const json = await res.json().catch(() => null);
        if (!active) return;
        const d = apiData(json);
        const ticket = d.ticket;
        if (!res.ok || !json?.success || !ticket) {
          playScanTone('error');
          const errMsg =
            (typeof json?.error === 'string' && json.error.trim()) ||
            (json?.error && typeof json.error.message === 'string' && json.error.message.trim()) ||
            'Satellite Voucher Could Not Be Verified';
          setScanHud({
            tone: 'error',
            title: 'Invalid Satellite Voucher',
            subtitle: errMsg,
            alerts: [{ code: 'VOUCHER_INVALID', severity: 'danger', label: 'Invalid Voucher' }],
          });
          return;
        }
        const isRedeemed = String(ticket.status || '').toLowerCase() === 'redeemed';
        const valText = Number.isFinite(Number(ticket.buyin_value))
          ? `$${Number(ticket.buyin_value).toLocaleString()}`
          : '';
        const targetHref = ticket.target_tournament_id
          ? `/commander/td/${encodeURIComponent(ticket.target_tournament_id)}/register?voucher=${encodeURIComponent(token)}`
          : `/commander/cashier?voucher=${encodeURIComponent(token)}`;
        playScanTone(isRedeemed ? 'alert' : 'success');
        setScanHud({
          tone: isRedeemed ? 'error' : 'success',
          title: isRedeemed
            ? `Voucher Already Redeemed (${ticket.voucher_code})`
            : `Satellite Seat Voucher ${valText}`.trim(),
          subtitle: [
            ticket.voucher_code,
            ticket.player_name,
            ticket.target_tournament_name ? `Target: ${ticket.target_tournament_name}` : '',
          ].filter(Boolean).join(' · '),
          alerts: [
            {
              code: isRedeemed ? 'VOUCHER_REDEEMED' : 'VOUCHER_READY',
              severity: isRedeemed ? 'warn' : 'info',
              label: isRedeemed ? 'Redeemed' : (d.signature_verified ? 'Signed Voucher Ready' : 'Voucher Ready'),
            },
          ],
          ...(!isRedeemed ? {
            actionLabel: ticket.target_tournament_id ? 'Redeem At TD Desk' : 'Redeem At Cashier',
            actionHref: targetHref,
            secondaryActionLabel: 'Open Cashier',
            secondaryHref: `/commander/cashier?voucher=${encodeURIComponent(token)}`,
          } : {}),
        });
        recordScanTelemetry({
          venueId,
          eventType: 'satellite_voucher_qr_lookup',
          message: `Satellite Voucher Scanned: ${ticket.voucher_code} (${ticket.status || 'issued'})`,
          detail: routerRef.current.pathname,
          metadata: {
            voucher_code: ticket.voucher_code,
            status: ticket.status || 'issued',
            signature_verified: Boolean(d.signature_verified),
          },
        });
      } catch {
        if (!active) return;
        playScanTone('error');
        setScanHud({
          tone: 'error',
          title: 'Voucher Lookup Offline',
          subtitle: 'Could Not Reach Satellite Voucher Service',
          alerts: [],
        });
      }
    };

    const resolveWorldHubProfileScan = async (parsed) => {
      const ref = String(parsed.profileRef || parsed.code || '').trim();
      if (!ref || ref.length < 2) return false;
      try {
        const res = await commanderFetch(
          `/api/commander/members/profiles-search?q=${encodeURIComponent(ref)}&venue_id=${encodeURIComponent(venueId)}&limit=5`
        );
        const json = await res.json().catch(() => null);
        if (!active || !res.ok || !json?.success) return false;
        const profiles = asArray(apiData(json).profiles);
        const lower = ref.toLowerCase();
        const match = profiles.find((p) => (
          String(p.id || '').toLowerCase() === lower ||
          String(p.username || '').toLowerCase() === lower
        )) || profiles[0];
        if (!match) return false;
        if (match.linked_member?.id) {
          playScanTone('success');
          setScanHud({
            tone: 'success',
            title: match.display_full_name || match.full_name || match.display_name || 'Linked Member',
            subtitle: 'Smarter.Poker Profile Linked - Opening Club Member Record',
            alerts: [{ code: 'HUB_LINKED', severity: 'info', label: 'World Hub Linked' }],
          });
          routerRef.current.push(`/commander/members/${encodeURIComponent(match.linked_member.id)}`);
          return true;
        }
        stashPendingWorldHubProfile(match, staff);
        playScanTone('success');
        const pName = match.display_full_name || match.full_name || match.display_name || match.username || 'Smarter.Poker Player';
        setScanHud({
          tone: 'success',
          title: pName,
          subtitle: 'Smarter.Poker Profile Matched - Opening Club Enrollment',
          alerts: [{ code: 'HUB_PROFILE_READY', severity: 'info', label: 'Auto-Link Ready' }],
        });
        recordScanTelemetry({
          venueId,
          eventType: 'world_hub_profile_qr_link',
          message: `World Hub Profile QR Matched: ${pName}`,
          detail: routerRef.current.pathname,
          metadata: { profile_id: match.id },
        });
        routerRef.current.push('/commander/members?link_hub_profile=1');
        return true;
      } catch {
        return false;
      }
    };

    if (typeof window !== 'undefined') {
      window.__commanderPowerHostActive = true;
      try { window.dispatchEvent(new CustomEvent('commander-power-host-ready')); } catch { /* ignore */ }
    }
    const resolveSeatReadyPassScan = async (parsed) => {
      const token = parsed.token || parsed.code || parsed.raw;
      if (!token) return;
      try {
        const res = await commanderFetch('/api/commander/waitlist/verify-seat-ready', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        const json = await res.json().catch(() => null);
        if (!active) return;
        if (!res.ok || !json?.success) {
          playScanTone('error');
          const msg = typeof json?.error === 'string' ? json.error : (json?.error?.message || 'Seat Ready Pass Invalid Or Expired');
          setScanHud({
            tone: 'error',
            title: 'Seat Ready Pass Rejected',
            subtitle: msg,
            alerts: [{ code: json?.code || 'EXPIRED_TOKEN', severity: 'danger', label: 'Seat Ready Pass Invalid' }],
          });
          return;
        }
        const payload = (json && typeof json.data === 'object' && json.data) ? json.data : {};
        const entry = payload.entry || {};
        const tNum = payload.table_number;
        playScanTone('success');
        setScanHud({
          tone: 'success',
          title: entry.player_name ? `${entry.player_name} - Seat Ready` : 'Seat Ready Express Pass Verified',
          subtitle: `${entry.game_type || 'Cash'} ${entry.stakes || ''}${tNum ? ` · Table ${tNum}` : ''} (${entry.status || 'called'})`.trim(),
          alerts: [{ code: 'SEAT_READY_VERIFIED', severity: 'info', label: tNum ? `Table ${tNum}` : 'Express Pass Verified' }],
          actionLabel: 'Open Waitlist Desk',
          actionHref: '/commander/waitlist/desk',
          ...(tNum ? { secondaryActionLabel: `Open Table ${tNum}`, secondaryHref: `/commander/floor?table=${tNum}` } : {}),
        });
      } catch {
        if (!active) return;
        playScanTone('error');
        setScanHud({
          tone: 'error',
          title: 'Seat Ready Verification Error',
          subtitle: 'Could Not Verify Express Pass - Check Connection',
          alerts: [],
        });
      }
    };

    const detach = attachWindowHardwareWedge({
      shouldIgnoreTarget: isHardwareWedgeIgnoredTarget,
      onDuplicate: () => {
        if (hardStopActiveRef.current) {
          playScanTone('error');
          return;
        }
        playScanTone('duplicate');
        setScanHud({
          tone: 'duplicate',
          title: 'Duplicate Scan Ignored',
          subtitle: 'Same Card Scanned Twice Within 1.5 Seconds',
          alerts: [],
        });
      },
      onScan: (parsed) => {
        // Ignore Socket Mobile S740 hardware configuration barcodes silently
        if (parsed?.kind === 'scanner_command') return;
        // Compliance hard-stop interlock: never let a subsequent scan overwrite an unacknowledged hard-stop modal
        if (hardStopActiveRef.current) {
          playScanTone('error');
          return;
        }
        // Staff Training / Sandbox Scan Mode: intercept scans locally with zero live API/DB writes
        if (isSandboxMode()) {
          const fixture = resolveSandboxScanFixture(parsed.code || parsed.raw);
          playScanTone(fixture.tone || 'success');
          const m = fixture.member;
          const isBlocked = fixture.outcome === 'blocked';
          setScanHud({
            tone: isBlocked ? 'error' : 'success',
            hardStop: isBlocked && ['MEMBER_BANNED', 'SELF_EXCLUDED', 'CARD_VELOCITY_LOCKED', 'STATION_VELOCITY_LOCKED'].includes(fixture.blockCode),
            isSandbox: true,
            member: m,
            title: `[Sandbox] ${m.first_name} ${m.last_name}`.trim(),
            subtitle: fixture.label,
            alerts: isBlocked
              ? [{ code: fixture.blockCode, severity: 'danger', label: fixture.label }]
              : evaluateMemberScanAlerts(m),
          });
          return;
        }
        let handledByActivePage = false;
        try {
          // Sent at the document so it reaches window from below: sent at window
          // itself, capture listeners get no turn before the page behind them.
          const ev = new CustomEvent(HARDWARE_SCAN_EVENT, { detail: parsed, cancelable: true, bubbles: true });
          document.dispatchEvent(ev);
          handledByActivePage = ev.defaultPrevented;
        } catch {
          // ignore
        }
        if (handledByActivePage) return;
        // Only show the fallback top-right scan badge when unhandled by the active page
        // (and never leak unmasked Driver's License PII into the badge).
        setWedgeScan(parsed);
        if (isStaffBadgeScan(parsed)) {
          playScanTone('alert');
          setScanHud({
            tone: 'success',
            title: 'Staff Badge Scanned',
            subtitle: 'Open Time Clock, Dealers, Or A Supervisor PIN Prompt To Use Staff Badges',
            alerts: [{ code: 'STAFF_BADGE', severity: 'info', label: parsed.code || 'Staff Badge' }],
            actionLabel: 'Open Time Clock',
            actionHref: '/commander/time-clock',
            secondaryActionLabel: 'Open Dealers',
            secondaryHref: '/commander/dealers',
          });
          return;
        }
        if (isReceiptVerifyScan(parsed)) {
          resolveReceiptVerifyScan(parsed);
          return;
        }
        if (isSatelliteVoucherScan(parsed)) {
          resolveSatelliteVoucherScan(parsed);
          return;
        }
        if (isSeatReadyPassScan(parsed)) {
          resolveSeatReadyPassScan(parsed);
          return;
        }
        if (isCustodyTicketScan(parsed)) {
          playScanTone('alert');
          setScanHud({
            tone: 'success',
            title: 'Custody Ticket QR Scanned',
            subtitle: 'Open Cashier Fill & Runner Drawer To Complete 2-Scan Custody Handoff',
            alerts: [{ code: 'CUSTODY_TICKET', severity: 'info', label: parsed.signed ? 'Signed CUST1 Ticket' : (parsed.code || 'Custody Ticket') }],
            actionLabel: 'Open Cashier',
            actionHref: '/commander/cashier',
          });
          return;
        }
        if (isBountyEnvelopeScan(parsed)) {
          playScanTone('alert');
          setScanHud({
            tone: 'success',
            title: 'Mystery Bounty Envelope Scanned',
            subtitle: 'Open Tournament Director Console To Verify And Reveal Envelope',
            alerts: [{ code: 'BOUNTY_ENVELOPE', severity: 'info', label: parsed.signed ? 'Signed BOUNTY1 Envelope' : (parsed.code || 'Bounty Envelope') }],
            actionLabel: 'Open Tournaments',
            actionHref: '/commander/tournaments',
          });
          return;
        }
        if (isSeatPlaqueScan(parsed)) {
          const tNum = parsed.seatPlaque?.tableNumber;
          const sNum = parsed.seatPlaque?.seatNumber;
          playScanTone('success');
          setScanHud({
            tone: 'success',
            title: `Table ${tNum} · Seat ${sNum}`,
            subtitle: 'Seat Plaque QR Scanned - Jump Directly To Floor Map Or Table Tablet',
            alerts: [{ code: 'SEAT_PLAQUE', severity: 'info', label: `T${tNum} S${sNum}` }],
            actionLabel: `Open Table ${tNum}`,
            actionHref: `/commander/floor?table=${tNum}`,
            secondaryActionLabel: 'Table Tablet',
            secondaryHref: `/commander/tablet/${tNum}`,
          });
          return;
        }
        if (parsed.kind === 'seat_transfer') {
          playScanTone('alert');
          setScanHud({
            tone: 'success',
            title: 'Seat Transfer Ticket Scanned',
            subtitle: `Table ${parsed.transfer?.fromTable || '?'} -> Table ${parsed.transfer?.toTable || '?'} Seat ${parsed.transfer?.toSeat || '?'}`,
            alerts: [{ code: 'SEAT_TRANSFER', severity: 'info', label: 'Must-Move / Break Ticket' }],
            actionLabel: 'Open Must-Move',
            actionHref: '/commander/must-move',
          });
          return;
        }
        if (parsed.kind === 'bag_tag') {
          playScanTone('alert');
          setScanHud({
            tone: 'success',
            title: 'Tournament Bag & Tag Scanned',
            subtitle: parsed.code || 'Open Tournament Console To Record Bagged Stack',
            alerts: [{ code: 'BAG_TAG', severity: 'info', label: parsed.code || 'Bag & Tag' }],
            actionLabel: 'Open Tournaments',
            actionHref: '/commander/tournaments',
          });
          return;
        }
        if (isWorldHubProfileScan(parsed)) {
          resolveWorldHubProfileScan(parsed).then((handled) => {
            if (!handled && active) {
              playScanTone('error');
              setScanHud({
                tone: 'error',
                title: 'Player Profile Not Found',
                subtitle: 'No Smarter.Poker Account Matched That Profile QR',
                alerts: [],
              });
            }
          });
          return;
        }
        if (isDriverLicenseScan(parsed)) {
          resolveDriverLicenseScan(parsed);
          return;
        }
        if (isMemberCardScan(parsed)) {
          resolveAndSnapToMember(parsed);
          return;
        }
        if (parsed.lookupQuery) {
          setQuery(parsed.lookupQuery);
          setPaletteOpen(true);
        }
      },
    });
    return () => {
      active = false;
      if (typeof window !== 'undefined') window.__commanderPowerHostActive = false;
      detach();
    };
  }, [venueId, tabletKioskLocked]);

  useEffect(() => {
    if (!scanHud) return undefined;
    // Compliance hard-stop modals MUST NEVER auto-dismiss - require explicit staff acknowledgment.
    if (isHardStopHud(scanHud)) return undefined;
    const ttlMs = scanHud.tone === 'error' ? 12000 : 5500;
    const t = setTimeout(() => setScanHud(null), ttlMs);
    return () => clearTimeout(t);
  }, [scanHud]);

  useEffect(() => {
    if (!wedgeScan) return undefined;
    const t = setTimeout(() => setWedgeScan(null), 5000);
    return () => clearTimeout(t);
  }, [wedgeScan]);

  // Global keyboard listener: Cmd/Ctrl+K for Palette, '?' for Shortcuts, Escape to close
  useEffect(() => {
    if (!venueId || tabletKioskLocked) return undefined;
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && String(e.key || '').toLowerCase() === 'k') {
        e.preventDefault();
        setShortcutsOpen(false);
        setRulebookOpen(false);
        setPaletteOpen((prev) => !prev);
        return;
      }
      if (e.key === 'Escape') {
        if (rulebookOpen) {
          e.preventDefault();
          setRulebookOpen(false);
          return;
        }
        if (paletteOpen) {
          e.preventDefault();
          setPaletteOpen(false);
          return;
        }
        if (shortcutsOpen) {
          e.preventDefault();
          setShortcutsOpen(false);
          return;
        }
      }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target) && !isHardwareWedgeBurstActive()) {
        const searchField = Array.from(
          document.querySelectorAll('input[type="search"], input[placeholder*="Search" i]')
        ).find((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && !el.disabled;
        });
        if (searchField) {
          e.preventDefault();
          searchField.focus();
          if (typeof searchField.select === 'function') searchField.select();
          return;
        }
      }
      if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target) && !isHardwareWedgeBurstActive()) {
        e.preventDefault();
        setPaletteOpen(false);
        setRulebookOpen(false);
        setShortcutsOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [venueId, tabletKioskLocked, paletteOpen, shortcutsOpen, rulebookOpen]);

  // Focus search box when palette opens and fetch open tables snapshot
  useEffect(() => {
    if (!paletteOpen) {
      setQuery('');
      setActiveIndex(0);
      setMemberResults([]);
      setFreerollResults([]);
      setMemberSearchNotice('');
      return undefined;
    }
    const timer = setTimeout(() => inputRef.current?.focus(), 20);
    const controller = new AbortController();
    if (venueId) {
      commanderFetchJSON(`/api/commander/tables?venue_id=${encodeURIComponent(venueId)}`, { signal: controller.signal })
        .then((json) => {
          if (json?.success) {
            const d = apiData(json);
            const list = asArray(d.tables).length > 0 ? asArray(d.tables) : asArray(json.data);
            setLiveTables(list.filter((t) => t && t.status === 'in_use').slice(0, 20));
          }
        })
        .catch(() => {});
    }
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [paletteOpen, venueId]);

  // Debounced live member search when query >= 2 chars
  useEffect(() => {
    if (!paletteOpen || !venueId) return undefined;
    const q = query.trim();
    if (q.length < 2) {
      setMemberResults([]);
      setFreerollResults([]);
      setMemberSearchNotice('');
      setMemberSearching(false);
      return undefined;
    }
    const controller = new AbortController();
    setMemberSearching(true);
    const t = setTimeout(() => {
      commanderFetchJSON(
        `/api/commander/members/search?venue_id=${encodeURIComponent(venueId)}&q=${encodeURIComponent(q)}&limit=5`,
        { signal: controller.signal }
      )
        .then((json) => {
          if (json?.card_other_venue) {
            setMemberResults([]);
            setMemberSearchNotice(json.error_notice || 'This Card Belongs To A Different Club');
          } else if (json?.success) {
            setMemberSearchNotice('');
            const d = apiData(json);
            const list = asArray(d.members).length > 0 ? asArray(d.members) : asArray(json.data);
            setMemberResults(list.slice(0, 5));
          } else {
            setMemberSearchNotice('');
            setMemberResults([]);
          }
        })
        .catch(() => {
          setMemberSearchNotice('');
          setMemberResults([]);
        })
        .finally(() => setMemberSearching(false));

      // 2-second Floor Cmd+K Freeroll Qualification Quick Lookup (fail-silent)
      commanderFetchJSON(
        `/api/commander/freerolls/quick-lookup?q=${encodeURIComponent(q)}&venue_id=${encodeURIComponent(venueId)}`,
        { signal: controller.signal }
      )
        .then((json) => {
          if (controller.signal.aborted) return;
          if (!json || json.success === false) {
            setFreerollResults([]);
            return;
          }
          const d = apiData(json);
          const list = asArray(d.results).length > 0
            ? asArray(d.results)
            : asArray(d.players).length > 0
              ? asArray(d.players)
              : asArray(d.matches).length > 0
                ? asArray(d.matches)
                : asArray(d.qualifications).length > 0
                  ? asArray(d.qualifications)
                  : asArray(json.data);
          setFreerollResults(list.filter((r) => r && typeof r === 'object').slice(0, 5));
        })
        .catch(() => {
          if (!controller.signal.aborted) setFreerollResults([]);
        });
    }, 180);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [paletteOpen, venueId, query]);

  // Background check for urgent/high pending floor calls (only when authenticated & not on /commander/floor-calls)
  const fetchUrgentFloorCalls = useCallback(async (signal) => {
    if (!venueId || !canClaimCalls || onFloorCallsPage) return;
    try {
      const opts = signal ? { signal } : {};
      const json = await commanderFetchJSON(
        `/api/commander/floor-calls?venue_id=${encodeURIComponent(venueId)}&status=pending`,
        opts
      ).catch(() => null);
      if (!json?.success) return;
      const d = apiData(json);
      const list = asArray(d.floor_calls).length > 0
        ? asArray(d.floor_calls)
        : asArray(d.calls).length > 0
          ? asArray(d.calls)
          : asArray(json.data);
      const urgent = list.filter((c) => c && (c.priority === 'urgent' || c.priority === 'high') && c.status === 'pending');
      let hasBrandNew = false;
      for (const c of urgent) {
        if (c.id && !seenUrgentIdsRef.current.has(c.id)) {
          seenUrgentIdsRef.current.add(c.id);
          hasBrandNew = true;
        }
      }
      if (hasBrandNew) {
        playUrgentFloorCall();
      }
      setUrgentCalls(urgent.slice(0, 3));
    } catch {
      // non-fatal background check
    }
  }, [venueId, canClaimCalls, onFloorCallsPage]);

  useEffect(() => {
    if (!venueId || !canClaimCalls || onFloorCallsPage) {
      setUrgentCalls([]);
      return undefined;
    }
    const controller = new AbortController();
    fetchUrgentFloorCalls(controller.signal);
    const interval = setInterval(() => fetchUrgentFloorCalls(controller.signal), 45000);
    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [venueId, onFloorCallsPage, fetchUrgentFloorCalls]);

  useCommanderSync(venueId || '', () => {
    if (!onFloorCallsPage) fetchUrgentFloorCalls();
  }, { entities: ['floor_calls'] });

  const filteredRoutes = useMemo(
    () => filterRouteCatalog(COMMANDER_ROUTE_CATALOG, query, staffRole, homeHost).slice(0, 12),
    [query, staffRole, homeHost]
  );

  const filteredTables = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return liveTables.slice(0, 4);
    return liveTables.filter((t) => {
      const label = `table ${t.table_number} ${t.table_name || ''} ${t.game_type || ''} ${t.stakes || ''}`.toLowerCase();
      return label.includes(q);
    }).slice(0, 4);
  }, [liveTables, query]);

  const filteredTdaRules = useMemo(() => {
    const q = query.trim();
    if (q.length < 2) return [];
    return searchTdaRules(q).slice(0, 4);
  }, [query]);

  const showRulebookAction = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const hay = 'tda rulebook lookup poker rules ruling citation floor cash house';
    return q.split(/\s+/).every((tok) => hay.includes(tok)) || filteredTdaRules.length > 0;
  }, [query, filteredTdaRules.length]);

  const filteredThemeCommands = useMemo(() => {
    const q = query.trim().toLowerCase();
    const commands = [
      {
        key: 'action-theme-light',
        kind: 'theme_action',
        themeMode: 'light',
        label: 'Switch To Light Mode',
        sub: effectiveTheme === 'light' ? 'Currently Active · Brushed Silver Surface' : 'Brushed Silver Surface For Bright Rooms',
        keywords: 'light mode theme appearance bright day silver',
      },
      {
        key: 'action-theme-dark',
        kind: 'theme_action',
        themeMode: 'dark',
        label: 'Switch To Dark Mode',
        sub: effectiveTheme === 'dark' ? 'Currently Active · Navy Satin Surface' : 'Default Low-Glare Navy Satin Surface',
        keywords: 'dark mode theme appearance night navy default',
      },
      {
        key: 'action-theme-auto',
        kind: 'theme_action',
        themeMode: 'auto',
        label: 'Use Auto Theme',
        sub: 'Follow Room Day/Night Schedule Or Device Setting',
        keywords: 'auto theme appearance schedule system os light dark',
      },
      {
        key: 'action-theme-reset',
        kind: 'theme_action',
        themeMode: 'reset',
        label: 'Use Room Default Theme',
        sub: 'Clear Local Device Override And Follow Room Schedule',
        keywords: 'reset room default theme appearance clear override',
      },
      {
        key: 'action-theme-contrast',
        kind: 'theme_action',
        themeMode: 'high_contrast',
        label: highContrast ? 'Disable High-Contrast Boost' : 'Enable Daylight High-Contrast Boost',
        sub: 'Crisper WCAG AAA Ink & Borders For Bright Rooms',
        keywords: 'high contrast glare daylight bright accessibility theme',
      },
      {
        key: 'action-theme-night-dim',
        kind: 'theme_action',
        themeMode: 'night_dim',
        label: 'Toggle Overnight Low-Glare Night Shift',
        sub: 'Soften Peak White Luminance In Dark Mode For Overnight Shifts',
        keywords: 'night shift dim glare overnight dark theme appearance',
      },
    ];
    if (!q) return [];
    return commands.filter((cmd) => {
      const hay = `${cmd.label} ${cmd.sub} ${cmd.keywords}`.toLowerCase();
      return q.split(/\s+/).every((tok) => hay.includes(tok));
    });
  }, [query, effectiveTheme, highContrast]);

  const navItems = useMemo(() => {
    const items = [];
    for (const cmd of filteredThemeCommands) {
      items.push(cmd);
    }
    if (showRulebookAction) {
      items.push({
        key: 'action-tda-rulebook',
        kind: 'rulebook_action',
        label: 'TDA Rulebook Lookup',
        sub: '2024/2026 Poker TDA Rules & Live Cash House Standards',
        initialQuery: query.trim(),
      });
    }
    for (const rule of filteredTdaRules) {
      items.push({
        key: `tda-${rule.id}`,
        kind: 'tda_rule',
        label: `${rule.source === 'House' ? `Cash Rule ${rule.number}` : `Rule ${rule.number}`} - ${rule.title}`,
        sub: `${rule.edition} · ${rule.category}`,
        rule,
      });
    }
    for (const fr of freerollResults) {
      const playerName = fr.player_name || fr.display_name || 'Player';
      const statusText = formatFreerollQuickLookupStatus(fr);
      const eventPrefix = fr.freeroll_name ? `${fr.freeroll_name} · ` : '';
      const targetHref = fr.freeroll_id
        ? `/commander/freerolls?freeroll_id=${encodeURIComponent(fr.freeroll_id)}`
        : '/commander/freerolls';
      items.push({
        key: `freeroll-${fr.id || `${fr.freeroll_id || 'fr'}-${playerName}`}`,
        kind: 'freeroll_progress',
        label: `${playerName} · ${statusText}`,
        sub: `${eventPrefix}Freeroll Progress`,
        href: targetHref,
      });
    }
    for (const m of memberResults) {
      const name = [m.first_name, m.last_name].filter(Boolean).join(' ') || m.member_number || 'Member';
      items.push({
        key: `member-${m.id}`,
        kind: 'member',
        label: name,
        sub: m.member_number ? `Member #${m.member_number}` : 'Member Profile',
        href: `/commander/members/${m.id}`,
        cashierHref: `/commander/cashier?member_id=${encodeURIComponent(m.id)}`,
      });
    }
    for (const t of filteredTables) {
      items.push({
        key: `table-${t.id}`,
        kind: 'table',
        label: tableDisplayName(t.table_number, t.table_name),
        sub: [t.game_type, t.stakes].filter(Boolean).join(' ') || 'Active Table',
        href: `/commander/table/${t.id}`,
      });
    }
    for (const r of filteredRoutes) {
      items.push({
        key: `route-${r.href}`,
        kind: 'route',
        label: r.label,
        sub: r.group,
        href: r.href,
      });
    }
    return items;
  }, [filteredThemeCommands, showRulebookAction, query, filteredTdaRules, freerollResults, memberResults, filteredTables, filteredRoutes]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const navigateTo = useCallback((href) => {
    setPaletteOpen(false);
    setShortcutsOpen(false);
    setRulebookOpen(false);
    router.push(href).catch(() => {});
  }, [router]);

  const openRulebook = useCallback((initialQ = '', ruleId = '') => {
    setPaletteOpen(false);
    setShortcutsOpen(false);
    setRulebookQuery(initialQ);
    setRulebookRuleId(ruleId);
    setRulebookOpen(true);
  }, []);

  const handleCopyRuleCitation = useCallback(async (rule) => {
    const citation = formatRuleCitation(rule);
    if (!citation) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(citation);
        playSuccess();
        setBannerToast({ type: 'success', text: `Copied ${citation}` });
        return;
      }
    } catch {
      // Fallback toast below
    }
    setBannerToast({ type: 'error', text: 'Could Not Copy Rule Citation' });
  }, []);

  const handleActivateNavItem = useCallback((item) => {
    if (!item) return;
    if (item.kind === 'theme_action' && item.themeMode) {
      handleSetThemeMode(item.themeMode);
      return;
    }
    if (item.kind === 'rulebook_action') {
      openRulebook(item.initialQuery || '', '');
      return;
    }
    if (item.kind === 'tda_rule' && item.rule) {
      openRulebook(item.rule.title || '', item.rule.id || '');
      return;
    }
    if (item.href) {
      navigateTo(item.href);
    }
  }, [handleSetThemeMode, openRulebook, navigateTo]);

  const handlePaletteKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (navItems.length > 0 ? (prev + 1) % navItems.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (navItems.length > 0 ? (prev - 1 + navItems.length) % navItems.length : 0));
    } else if (e.key === 'Enter' && navItems[activeIndex]) {
      e.preventDefault();
      handleActivateNavItem(navItems[activeIndex]);
    }
  };

  const handleQuickFloorCall = async (callType) => {
    if (!venueId || dispatchingCall) return;
    setDispatchingCall(callType);
    try {
      const tableNum = callTableNum ? parseInt(callTableNum, 10) : null;
      const res = await commanderFetch('/api/commander/floor-calls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          table_number: Number.isFinite(tableNum) && tableNum > 0 ? tableNum : null,
          reason: callType,
          priority: callType === 'security' ? 'urgent' : 'high',
          description: `Quick Dispatch From Command Palette`,
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        playSuccess();
        broadcastChange('floor_calls');
        setBannerToast({ type: 'success', text: `Dispatched ${callType.replace('_', ' ').toUpperCase()} Call` });
        setCallTableNum('');
        setPaletteOpen(false);
      } else {
        setBannerToast({ type: 'error', text: 'Could Not Dispatch Floor Call' });
      }
    } catch {
      setBannerToast({ type: 'error', text: 'Network Error Dispatching Floor Call' });
    } finally {
      setDispatchingCall('');
    }
  };

  const handleAckUrgent = async (callId) => {
    if (!canClaimCalls || !venueId || !callId || ackingId) return;
    setAckingId(callId);
    try {
      const res = await commanderFetch('/api/commander/floor-calls', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: callId, status: 'acknowledged' }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        playSuccess();
        setUrgentCalls((prev) => prev.filter((c) => c.id !== callId));
        broadcastChange('floor_calls');
      } else {
        setBannerToast({ type: 'error', text: res.status === 409 ? 'Another Operator Changed This Call.' : 'Could Not Claim The Floor Call.' });
        await fetchUrgentFloorCalls();
      }
    } catch {
      setBannerToast({ type: 'error', text: 'Connection Lost. Refresh The Call Before Trying Again.' });
    } finally {
      setAckingId(null);
    }
  };

  const handleToggleMute = () => {
    const next = toggleAudioMuted();
    setMuted(next);
    if (!next) playSuccess({ force: true });
  };

  const handleToggleSandbox = () => {
    const next = toggleSandboxMode();
    setSandboxActive(next);
    setBannerToast({
      type: 'success',
      text: next
        ? 'Training Sandbox Mode Active - Simulated Practice Session'
        : 'Exited Training Sandbox Mode',
    });
  };

  if (tabletKioskLocked) return null;
  if (!venueId) return <ClubSwitchNotice notice={clubSwitch.notice} onDone={clubSwitch.dismiss} />;

  return (
    <>
      <ClubSwitchNotice notice={clubSwitch.notice} onDone={clubSwitch.dismiss} />
      {/* Training Sandbox Mode Banner (top-left, unmistakable cyan/blue indicator) */}
      {sandboxActive && (
        <div
          role="status"
          data-testid="commander-sandbox-banner"
          className="fixed top-3 left-3 z-[74] max-w-[92vw] px-4 py-2 rounded-xl bg-[#0C55C0] border-2 border-[#1054AE] text-[#F2F7FF] text-xs font-bold shadow-2xl flex items-center gap-3 print:hidden"
        >
          <FlaskConical className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <span>Training Sandbox Mode Active - Simulated Practice Session</span>
          <button
            type="button"
            onClick={handleToggleSandbox}
            className="px-2.5 py-1 rounded-lg bg-[#040D18] border border-[#1054AE] text-[#F2F7FF] hover:bg-[#132A42] text-xs font-bold shrink-0 transition-colors"
          >
            Exit Sandbox
          </button>
        </div>
      )}

      {/* Offline Desk Banner: offline status, queued count, Synced, Needs Attention (top-center) */}
      <OfflineDeskBanner
        isOnline={isOnline}
        rows={offlineRows}
        syncedText={reconnectToast}
        onDismissSynced={() => setReconnectToast(null)}
        onRetry={() => flushRef.current?.()}
      />

      {/* Quick Jump dock (bottom-left, desktop): one small button at rest,
          the full toolbar on hover, focus or a first tap. */}
      <div
        ref={dockRef}
        data-power-host=""
        data-quick-jump-dock={dockOpen ? 'open' : dockYield ? 'yielding' : 'resting'}
        data-device-check-skip={dockYield && !dockOpen ? '' : undefined}
        style={{ ...dockBottom, left: `${DOCK_LEFT_PX}px` }}
        onMouseEnter={() => setDockOpen(true)}
        onMouseLeave={() => setDockOpen(false)}
        onFocus={() => setDockOpen(true)}
        onBlur={closeDockOnBlur}
        className={`hidden md:flex fixed z-40 items-center gap-1.5 print:hidden transition-opacity duration-150 ${
          dockYield && !dockOpen ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <button
          type="button"
          onClick={() => (dockOpen ? setPaletteOpen(true) : setDockOpen(true))}
          aria-label="Open Command Palette (Cmd+K)"
          aria-expanded={dockOpen}
          title="Quick Jump (Cmd+K)"
          className={`flex items-center justify-center gap-2 h-9 rounded-xl bg-[#0A1829]/95 border shadow-lg text-xs font-semibold transition-colors ${
            dockOpen ? 'px-3' : 'w-9'
          } ${
            muted && !dockOpen
              ? 'border-[#EF4444]/60 text-[#FCA5A5]'
              : 'border-[#445E77] text-[#BDD0E2] hover:text-[#F2F7FF] hover:border-[#1054AE]'
          }`}
        >
          <Command className={`${dockOpen ? 'w-3.5 h-3.5' : 'w-4 h-4'} text-[#F2F7FF]`} aria-hidden="true" />
          {dockOpen && <span>Quick Jump</span>}
          {dockOpen && (
            <kbd className="px-1.5 py-0.5 rounded bg-[#040D18] border border-[#2A4560] text-[#F2F7FF] font-mono text-xs">
              ⌘K
            </kbd>
          )}
        </button>
        {dockOpen && (
          <>
            <button
              type="button"
              onClick={() => openRulebook('', '')}
              aria-label="Open TDA Rulebook Lookup"
              title="TDA Rulebook Lookup"
              className="p-2 rounded-xl bg-[#0A1829]/95 border border-[#445E77] text-[#F2F7FF] hover:text-[#F2F7FF] hover:border-[#1054AE] shadow-lg transition-colors"
            >
              <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Keyboard Shortcuts (?)"
              title="Keyboard Shortcuts (?)"
              className="p-2 rounded-xl bg-[#0A1829]/95 border border-[#445E77] text-[#BDD0E2] hover:text-[#F2F7FF] hover:border-[#1054AE] shadow-lg transition-colors"
            >
              <Keyboard className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleQuickToggleTheme}
              aria-pressed={effectiveTheme === 'light'}
              aria-label={effectiveTheme === 'light' ? 'Switch To Dark Mode' : 'Switch To Light Mode'}
              title={effectiveTheme === 'light' ? 'Switch To Dark Mode' : 'Switch To Light Mode'}
              data-dock-theme-toggle=""
              className="p-2 rounded-xl bg-[#0A1829]/95 border border-[#445E77] text-[#BDD0E2] hover:text-[#F2F7FF] hover:border-[#1054AE] shadow-lg transition-colors"
            >
              {effectiveTheme === 'light' ? (
                <Moon className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Sun className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={handleToggleHighContrast}
              aria-pressed={highContrast}
              aria-label={highContrast ? 'Disable High-Contrast Floor Mode' : 'Enable High-Contrast Floor Mode'}
              title={highContrast ? 'High-Contrast Mode On' : 'High-Contrast Mode Off'}
              className={`p-2 rounded-xl bg-[#0A1829]/95 border shadow-lg transition-colors ${
                highContrast
                  ? 'border-[#F2F7FF] text-[#F2F7FF]'
                  : 'border-[#445E77] text-[#BDD0E2] hover:text-[#F2F7FF] hover:border-[#1054AE]'
              }`}
            >
              <Contrast className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={muted ? 'Unmute Commander Audio Alerts' : 'Mute Commander Audio Alerts'}
              title={muted ? 'Unmute Audio Alerts' : 'Mute Audio Alerts'}
              className={`p-2 rounded-xl bg-[#0A1829]/95 border shadow-lg transition-colors ${
                muted
                  ? 'border-[#EF4444]/60 text-[#EF4444]'
                  : 'border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE]'
              }`}
            >
              {muted ? <VolumeX className="w-3.5 h-3.5" aria-hidden="true" /> : <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />}
            </button>
          </>
        )}
      </div>

      {/* Live Urgent Floor Call Floating Pill (bottom-right, only off /commander/floor-calls) */}
      {canClaimCalls && !onFloorCallsPage && urgentCalls.length > 0 && (
        <div
          role="alert"
          data-power-host=""
          style={dockBottom}
          className="fixed right-4 z-40 w-[min(92vw,340px)] space-y-2 print:hidden"
        >
          {urgentSplit.waiting.length > 0 && (
            <button
              type="button"
              onClick={() => navigateTo('/commander/floor-calls')}
              className="ml-auto flex items-center gap-2 min-h-[44px] px-3 rounded-full bg-[#0A1829] border-2 border-[#EF4444] text-xs font-bold text-[#FCA5A5] shadow-2xl"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" aria-hidden="true" />
              <span>
                {urgentSplit.waiting.length === 1 ? '1 Floor Call Waiting' : `${urgentSplit.waiting.length} Floor Calls Waiting`}
                {urgentSplit.oldestWaitingAt ? ` · ${formatAgeShort(urgentSplit.oldestWaitingAt)}` : ''}
              </span>
            </button>
          )}
          {urgentSplit.fresh.map((call) => (
            <div
              key={call.id}
              className="rounded-xl bg-[#0A1829] border-2 border-[#EF4444] p-3 shadow-2xl flex items-start justify-between gap-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#FCA5A5] uppercase tracking-wider">
                  <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444] shrink-0" aria-hidden="true" />
                  <span>{call.priority === 'urgent' ? 'Urgent Floor Call' : 'Priority Floor Call'}</span>
                  <span className="text-[#9FB3C8] font-mono">· {formatAgeShort(call.created_at)}</span>
                </div>
                <p className="text-sm font-bold text-[#F2F7FF] truncate mt-0.5">
                  {call.table_number ? `Table ${call.table_number} - ` : ''}
                  {String(call.reason || 'Floor Assistance').replace(/_/g, ' ')}
                </p>
                {call.description && (
                  <p className="text-xs text-[#BDD0E2] truncate mt-0.5">{formatFloorCallDescription(call.description)}</p>
                )}
              </div>
              <div className="flex flex-col gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={ackingId === call.id}
                  onClick={() => handleAckUrgent(call.id)}
                  className="px-2.5 py-1.5 rounded-lg bg-[#0C55C0] text-white text-xs font-bold hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Ack</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo('/commander/floor-calls?callId=' + encodeURIComponent(call.id))}
                  className="px-2.5 py-1 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-semibold hover:border-[#1054AE]"
                >
                  Open
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Command Palette Toast */}
      {bannerToast && (
        <div
          role="status"
          className="fixed top-16 right-4 z-[70] px-4 py-2.5 rounded-xl text-white text-xs font-bold shadow-2xl flex items-center gap-2 print:hidden"
          style={{ background: bannerToast.type === 'success' ? '#0C55C0' : '#DC2626' }}
        >
          <span>{bannerToast.text}</span>
          <button type="button" onClick={() => setBannerToast(null)} aria-label="Dismiss Notice" className="p-0.5">
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Global Command Palette Modal (Cmd/Ctrl+K) */}
      {paletteOpen && (
        <div
          className="fixed inset-0 z-[80] bg-black/75 flex items-start justify-center pt-[10vh] px-4 print:hidden"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Commander Command Palette"
            className="w-full max-w-2xl rounded-2xl bg-[#0A1829] border border-[#445E77] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Search Input Bar */}
            <div className="cmd-field-shell flex items-center gap-3 px-4 py-3 border-b border-[#2A4560] bg-[#040D18]">
              <Search className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handlePaletteKeyDown}
                placeholder="Jump To Any Screen, Member, Table, Or TDA Rule..."
                className="flex-1 bg-transparent text-[#F2F7FF] placeholder-[#9FB3C8] text-sm font-medium outline-none"
              />
              {memberSearching && (
                <span className="text-xs text-[#F2F7FF] font-semibold">Searching...</span>
              )}
              <button
                type="button"
                onClick={() => setPaletteOpen(false)}
                aria-label="Close Command Palette"
                className="p-1.5 rounded-lg text-[#BDD0E2] hover:text-white hover:bg-[#132A42]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {/* Results List */}
            <div className="max-h-[48vh] overflow-y-auto p-2 space-y-1">
              {memberSearchNotice && (
                <div
                  role="alert"
                  className="mx-1 mb-2 px-3 py-2.5 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/50 text-xs font-bold text-[#EF4444] flex items-center gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{memberSearchNotice}</span>
                </div>
              )}
              {navItems.length === 0 ? (
                <div className="py-10 text-center text-sm text-[#BDD0E2]">
                  No Matching Screens, Members, Tables, Or TDA Rules Found.
                </div>
              ) : (
                navItems.map((item, idx) => {
                  const isActive = idx === activeIndex;
                  return (
                    <div
                      key={item.key}
                      data-testid={item.kind === 'freeroll_progress' ? 'cmdk-freeroll-progress-item' : undefined}
                      onMouseEnter={() => setActiveIndex(idx)}
                      className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl transition-colors ${
                        isActive ? 'bg-[#132A42] border border-[#1054AE]/50' : 'border border-transparent hover:bg-[#132A42]/60'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleActivateNavItem(item)}
                        className="flex items-center gap-3 min-w-0 flex-1 text-left"
                      >
                        <div className="w-8 h-8 rounded-lg bg-[#040D18] border border-[#2A4560] flex items-center justify-center shrink-0">
                          {item.kind === 'theme_action' ? (
                            item.themeMode === 'light' ? (
                              <Sun className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                            ) : item.themeMode === 'dark' ? (
                              <Moon className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                            ) : (
                              <Monitor className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                            )
                          ) : item.kind === 'rulebook_action' || item.kind === 'tda_rule' ? (
                            <BookOpen className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                          ) : item.kind === 'member' ? (
                            <Users className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                          ) : item.kind === 'table' ? (
                            <Table2 className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                          ) : (
                            <Sparkles className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-[#F2F7FF] truncate">{item.label}</div>
                          <div className="text-xs text-[#9FB3C8] truncate">{item.sub}</div>
                        </div>
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {item.kind === 'tda_rule' && item.rule && (
                          <button
                            type="button"
                            onClick={() => handleCopyRuleCitation(item.rule)}
                            aria-label={`Copy Citation For ${item.label}`}
                            className="px-2.5 py-1 rounded-lg bg-[#132240] border border-[#445E77] text-[#F2F7FF] text-xs font-bold hover:border-[#1054AE] inline-flex items-center gap-1"
                          >
                            <Copy className="w-3 h-3" aria-hidden="true" />
                            <span>Copy</span>
                          </button>
                        )}
                        {item.kind === 'freeroll_progress' && (
                          <span className="px-2 py-0.5 rounded-full bg-[#1054AE] text-[#FFFFFF] text-[11px] font-bold">
                            Freeroll Progress
                          </span>
                        )}
                        {item.cashierHref && (
                          <button
                            type="button"
                            onClick={() => navigateTo(item.cashierHref)}
                            className="px-2.5 py-1 rounded-lg bg-[#0C55C0] text-white text-xs font-bold hover:bg-[#1054AE]"
                          >
                            Cashier
                          </button>
                        )}
                        <ArrowRight className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* 1-Tap Floor Call Dispatch Strip */}
            <div className="px-4 py-3 border-t border-[#2A4560] bg-[#040D18] space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider inline-flex items-center gap-1.5">
                  <Bell className="w-3.5 h-3.5" aria-hidden="true" /> Instant Floor Call Dispatch
                </span>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    max="250"
                    value={callTableNum}
                    onChange={(e) => setCallTableNum(e.target.value)}
                    placeholder="Table #"
                    aria-label="Floor Call Table Number"
                    className="w-24 h-8 px-2.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs text-[#F2F7FF] placeholder-[#9FB3C8] outline-none focus:border-[#1054AE]"
                  />
                  <button
                    type="button"
                    onClick={handleToggleSandbox}
                    aria-pressed={sandboxActive}
                    className={`h-8 px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                      sandboxActive
                        ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                        : 'bg-[#0A1829] border-[#445E77] text-[#BDD0E2] hover:text-[#F2F7FF] hover:border-[#1054AE]'
                    }`}
                  >
                    <FlaskConical className={`w-3.5 h-3.5 ${sandboxActive ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`} aria-hidden="true" />
                    <span>{sandboxActive ? 'Training Sandbox On' : 'Training Sandbox'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    className="h-8 px-2.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs font-semibold text-[#BDD0E2] hover:text-white inline-flex items-center gap-1.5"
                  >
                    {muted ? <VolumeX className="w-3.5 h-3.5 text-[#EF4444]" aria-hidden="true" /> : <Volume2 className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />}
                    <span>{muted ? 'Audio Muted' : 'Audio On'}</span>
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {QUICK_CALL_TYPES.map((ct) => (
                  <button
                    key={ct.id}
                    type="button"
                    disabled={Boolean(dispatchingCall)}
                    onClick={() => handleQuickFloorCall(ct.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors disabled:opacity-50 ${
                      ct.id === 'security'
                        ? 'bg-[#EF4444]/20 border border-[#EF4444]/60 text-[#FCA5A5] hover:bg-[#EF4444]/30'
                        : 'bg-[#132A42] border border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE]'
                    }`}
                  >
                    {dispatchingCall === ct.id ? 'Sending...' : ct.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Keyboard Shortcuts Cheat Sheet Modal ('?') */}
      {shortcutsOpen && (
        <div
          className="fixed inset-0 z-[80] bg-black/75 flex items-center justify-center p-4 print:hidden"
          onClick={() => setShortcutsOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Commander Keyboard Shortcuts"
            className="w-full max-w-xl rounded-2xl bg-[#0A1829] border border-[#445E77] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#2A4560] bg-[#040D18]">
              <div className="flex items-center gap-2">
                <Keyboard className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
                <h2 className="text-base font-bold text-[#F2F7FF]">Commander Keyboard Shortcuts</h2>
              </div>
              <button
                type="button"
                onClick={() => setShortcutsOpen(false)}
                aria-label="Close Keyboard Shortcuts"
                className="p-1.5 rounded-lg text-[#BDD0E2] hover:text-white hover:bg-[#132A42]"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
              {KEYBOARD_SHORTCUT_GROUPS.map((group) => (
                <div key={group.title} className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                    {group.title}
                  </h3>
                  <div className="space-y-1.5">
                    {group.items.map((item) => (
                      <div
                        key={`${group.title}-${item.keys}`}
                        className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-[#040D18] border border-[#2A4560]"
                      >
                        <span className="text-sm text-[#BDD0E2]">{item.desc}</span>
                        <kbd className="px-2 py-1 rounded-md bg-[#132A42] border border-[#445E77] text-xs font-mono font-bold text-[#F2F7FF] shrink-0">
                          {item.keys}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Lazy-Loaded 2024/2026 Poker TDA Rulebook Lookup Modal */}
      {rulebookOpen && (
        <RulebookLookupModal
          isOpen={rulebookOpen}
          initialQuery={rulebookQuery}
          initialRuleId={rulebookRuleId}
          onClose={() => setRulebookOpen(false)}
        />
      )}

      {/* Universal 15-Second Undo Mis-Tap Toast */}
      {undoToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 left-4 z-[85] max-w-md rounded-2xl bg-[#0A1829] border border-[#1054AE]/70 shadow-2xl px-4 py-3 flex items-center gap-3 print:hidden"
        >
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-[#F2F7FF] truncate">{undoToast.label}</p>
            {undoToast.detail && (
              <p className="text-xs text-[#BDD0E2] truncate">{undoToast.detail}</p>
            )}
          </div>
          <SatinButton
            variant="primary"
            size="sm"
            disabled={undoBusy}
            onClick={async () => {
              if (undoBusy) return;
              setUndoBusy(true);
              try {
                const ok = await undoToast.onUndo();
                if (ok !== false) {
                  playSuccess();
                  setBannerToast({ type: 'success', text: `Undid: ${undoToast.label}` });
                }
              } catch (err) {
                setBannerToast({ type: 'error', text: err?.message || 'Unable To Undo Action' });
              } finally {
                setUndoBusy(false);
                setUndoToast(null);
              }
            }}
            className="px-3 py-1.5 text-xs font-extrabold shrink-0"
          >
            {undoBusy ? 'Undoing...' : 'Undo'}
          </SatinButton>
          <button
            type="button"
            onClick={() => setUndoToast(null)}
            aria-label="Dismiss Undo"
            className="p-1 rounded-lg text-[#BDD0E2] hover:text-white"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Global Face-Match & Compliance Alert HUD */}
      {scanHud && (
        <ScanResultHud
          hud={scanHud}
          onDismiss={() => setScanHud(null)}
          onAction={(h) => {
            if (h?.actionHref) {
              setScanHud(null);
              routerRef.current.push(h.actionHref);
            }
          }}
          onSecondaryAction={(h) => {
            if (h?.secondaryHref) {
              setScanHud(null);
              routerRef.current.push(h.secondaryHref);
            }
          }}
        />
      )}

      {/* Keep scanner focus feedback in document flow, clear of page controls. */}
      {venueId && !scanHud && (
        <div data-scanner-status-row="" className="hidden md:flex justify-end px-4 py-3 print:hidden">
          <SatinButton
            variant={windowFocused ? 'ghost' : 'primary'}
            size="sm"
            data-power-host=""
            data-device-check-skip=""
            data-testid="commander-scanner-armed-pill"
            onClick={() => {
              try { window.focus(); } catch { /* ignore */ }
              setWindowFocused(true);
            }}
            title={windowFocused ? 'Socket Mobile S740 Keyboard Wedge Is Armed On This Tab' : 'Click To Re-Arm Socket Mobile S740 Scanner Focus On This Tab'}
            className={`px-3 py-1.5 items-center gap-1.5 text-xs font-semibold transition-opacity ${
              windowFocused
                ? 'text-[#BDD0E2] opacity-80 pointer-events-none'
                : 'text-[#F2F7FF] opacity-100 pointer-events-auto'
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full ${windowFocused ? 'bg-[#1054AE]' : 'bg-[#EF4444]'}`}
            />
            {windowFocused ? 'S740 Ready' : 'Scanner Paused · Click To Arm'}
          </SatinButton>
        </div>
      )}

      {/* Global Scan-Anywhere Hardware Wedge Badge */}
      {wedgeScan && !scanHud && (
        <div
          role="status"
          className="fixed top-4 right-4 z-[86] rounded-xl bg-[#0A1829] border border-[#1054AE]/70 px-3.5 py-2 shadow-xl flex items-center gap-2 print:hidden"
        >
          <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <span className="text-xs font-bold text-[#F2F7FF]">
            Scanned ({wedgeScan.kind.replace(/_/g, ' ')}):{' '}
            {wedgeScan.kind === 'aamva_id' || wedgeScan.kind === 'magstripe'
              ? 'Driver License Parsed'
              : (wedgeScan.lookupQuery || wedgeScan.raw)}
          </span>
        </div>
      )}
      {/* Lazy-Loaded Offline Conflict Resolution Drawer */}
      <ConflictResolutionDrawer />
    </>
  );
}
