import { floorOperationKey, finishFloorOperation } from '../../../src/lib/commander/floorOperationKey';
import { CLUB_CHANGED, useConfirmationClub } from '../../../src/lib/commander/clubConfirmation';
/**
 * Waitlist Desk View - The Board
 * /commander/waitlist/desk
 * Table Captain 1:1+ Parity:
 * - Multi-Game Waitlist Signup (lazy-loaded modal)
 * - Signup Source Badges (Walk-In, Call-In, Phone, App, Table Change) + Filter + Search + Priority Reorder
 * - Dedicated Table Change / Transfer Queue (lazy-loaded drawer)
 * - Live 1-second Call-In Hold Countdown Timer + Re-Call SMS, Hold +5m, Mark Arrived, Seat Player, Pass, No-Show, Remove
 * - Split-brain-free exact table seating & normalized stakes matching
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { busEmit } from '../../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import {
  Loader2, Users, UserPlus, ArrowLeft, ArrowRight, ArrowRightLeft,
  MessageSquare, Phone, X, Plus, CheckCircle,
  Search, Clock, AlertTriangle, RefreshCw,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import { getVenueId, getStaffData, getStaffSession } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { resilientWrite } from '../../../src/lib/commander/resilientWrite';
import { pushUndoAction } from '../../../src/lib/commander/undoBus';
import { useConfirmAction } from '../../../src/components/commander/shared/ConfirmModal';
import { titleCase } from '../../../src/lib/commander/formatters';
import { lighten, darken } from '../../../src/lib/commander/colorUtils';
import { normalizeSdColors, DESK_COLOR_KEYS } from '../../../src/lib/commander/sdPalette';
const SdSwatchPicker = dynamic(() => import('../../../src/components/commander/shared/SdSwatchPicker'), { ssr: false });
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import PageHelp from '../../../src/components/commander/shared/PageHelp';
import ClubArenaTableFelt, {
  clubArenaRoomStyle, clubArenaDealerPuckStyle, seatScale, seatClass,
  SEAT_BOX_CLASS, SEAT_BOX_STYLE
} from '../../../src/components/commander/shared/ClubArenaTable';
import usePublicWaitlistAccess from '../../../src/hooks/usePublicWaitlistAccess';
import { apiData } from '../../../src/lib/commander/apiShape';
import { groupWaitMinutes } from '../../../src/lib/commander/waitEstimate';

const DealerTicker = dynamic(() => import('../../../src/components/commander/shared/DealerTicker'), { ssr: false });
const SkeletonDark = dynamic(() => import('../../../src/components/ui/SkeletonDark'), { ssr: false });
const AddPlayerModal = dynamic(() => import('../../../src/components/commander/waitlist/AddPlayerModal'), { ssr: false });
const TableChangeDrawer = dynamic(() => import('../../../src/components/commander/waitlist/TableChangeDrawer'), { ssr: false });
const TableChangeBoardPanel = dynamic(() => import('../../../src/components/commander/waitlist/TableChangeBoardPanel'), { ssr: false });
const DeskPowerPanel = dynamic(() => import('../../../src/components/commander/waitlist/DeskPowerPanel'), { ssr: false });
const WaitlistSecondaryModals = dynamic(() => import('../../../src/components/commander/waitlist/WaitlistSecondaryModals'), { ssr: false });
const TableDemandAdvisorPanel = dynamic(() => import('../../../src/components/commander/floor/TableDemandAdvisorPanel'), { ssr: false });
const WaitlistFairnessDrawer = dynamic(() => import('../../../src/components/commander/waitlist/WaitlistFairnessDrawer'), { ssr: false });
const WaitlistHistoryDrawer = dynamic(() => import('../../../src/components/commander/waitlist/WaitlistHistoryDrawer'), { ssr: false });
const TableRuleTagsDrawer = dynamic(() => import('../../../src/components/commander/tables/TableRuleTagsDrawer'), { ssr: false });

const playSeatCall = () => {
  import('../../../src/lib/commander/soundEngine')
    .then((m) => m.playSeatCall?.())
    .catch(() => {});
};
const triggerAnnounceSeatReady = (payload, opts) => (
  import('../../../src/lib/commander/paAnnouncer')
    .then((m) => Boolean(m.announceSeatReady?.(payload, opts)))
    .catch(() => false)
);

// Seat Player badges scale with the seat box; ~658px is its width in the 700px modal on desktop.
const sp = seatScale(658);


// Default customization (shared with displays/waitlist.js, every hex is an approved SD_SWATCHES color).
const DEFAULT_CUSTOM = {
  headerColor: '#3A8FC0',
  accentColor: '#86DAFF',
  bgColor: '#000000',
  cardBgColor: '#040D18',
  textColor: '#F2F7FF',
  borderColor: '#445E77',
  logoUrl: '',
  tickerMessage: '',
  gameTypes: [],
  playerFontSize: 28
};

const SOURCE_FILTERS = [
  { id: 'all', label: 'Filter' },
  { id: 'kiosk', label: 'Kiosk' },
  { id: 'web', label: 'Web' },
  { id: 'walk_in', label: 'Walk-In' },
  { id: 'call_in', label: 'Call-In' },
  { id: 'phone', label: 'Phone' },
  { id: 'app', label: 'App' },
  { id: 'table_change', label: 'Table Change' }
];

function normStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

/**
 * Parse composite game labels cleanly without mangling multi-word game names
 * (e.g. "BIG O $1/$3", "MIXED GAME $4/$8", "CRAZY PINEAPPLE $2/$5", or "NLH::$1/$3").
 */
function parseGameLabel(rawLabel) {
  const trimmed = String(rawLabel || '').trim();
  if (!trimmed) return { gameType: '', stakes: '' };
  if (trimmed.includes('::')) {
    const [gt, ...rest] = trimmed.split('::');
    return { gameType: gt.trim().toUpperCase(), stakes: rest.join('::').trim() };
  }
  const stakesMatch = trimmed.match(/^(.*?)\s+(\$?\d[\d,]*(?:\s*\/\s*\$?\d[\d,]*)+.*)$/);
  if (stakesMatch) {
    return {
      gameType: stakesMatch[1].trim().toUpperCase(),
      stakes: stakesMatch[2].trim()
    };
  }
  const lastSpace = trimmed.lastIndexOf(' ');
  if (lastSpace > 0 && /[\d/$]/.test(trimmed.slice(lastSpace + 1))) {
    return {
      gameType: trimmed.slice(0, lastSpace).trim().toUpperCase(),
      stakes: trimmed.slice(lastSpace + 1).trim()
    };
  }
  return { gameType: trimmed.toUpperCase(), stakes: '' };
}

/**
 * Dynamically compute arc-length parameterized ellipse positions for 1 dealer + N seats (2..10-max).
 */
function computeTableSeatPositions(seatCount) {
  const n = Math.min(10, Math.max(2, Number(seatCount) || 9));
  const totalPoints = n + 1;
  const rx = 47;
  const ry = 22;
  const cxE = 50;
  const cyE = 50;
  const STEPS = 360;
  const startAngle = Math.PI / 2;
  const cumArc = [0];
  for (let i = 1; i <= STEPS; i++) {
    const t0 = startAngle + ((i - 1) / STEPS) * 2 * Math.PI;
    const t1 = startAngle + (i / STEPS) * 2 * Math.PI;
    const dx = rx * (Math.cos(t1) - Math.cos(t0));
    const dy = ry * (Math.sin(t1) - Math.sin(t0));
    cumArc.push(cumArc[i - 1] + Math.sqrt(dx * dx + dy * dy));
  }
  const totalArc = cumArc[STEPS];
  const allPos = [];
  for (let p = 0; p < totalPoints; p++) {
    const target = (p / totalPoints) * totalArc;
    let idx = 1;
    while (idx <= STEPS && cumArc[idx] < target) idx++;
    const angle = startAngle + (idx / STEPS) * 2 * Math.PI;
    allPos.push({
      top: `${cyE + ry * Math.sin(angle)}%`,
      left: `${cxE + rx * Math.cos(angle)}%`
    });
  }
  const dealerPos = allPos[0];
  const seatPositions = allPos.slice(1).map(pos => {
    const t = parseFloat(pos.top);
    return t < 30 ? { ...pos, top: '30%' } : pos;
  });
  return { dealerPos, seatPositions };
}

function extractApiError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error;
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message;
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message;
  return fallback;
}

function resolveEntrySource(entry) {
  const notes = typeof entry?.notes === 'string' ? entry.notes : '';
  const tagMatch = notes.match(/\[SOURCE:([a-z_]+)\]/i);
  if (tagMatch) return tagMatch[1].toLowerCase();
  if (/\[TC:/i.test(notes)) return 'table_change';
  const raw = String(entry?.signup_method || 'walk_in').toLowerCase();
  if (raw === 'staff') return 'walk_in';
  return raw;
}

function getSourceBadgeMeta(source) {
  switch (source) {
    case 'table_change':
      return { label: 'Table Change', bg: 'rgba(34,211,238,0.18)', border: '#22D3EE', color: '#22D3EE' };
    case 'call_in':
      return { label: 'Call-In', bg: 'rgba(59,130,246,0.2)', border: '#3B82F6', color: '#93C5FD' };
    case 'phone':
      return { label: 'Phone', bg: 'rgba(56,189,248,0.18)', border: '#38BDF8', color: '#86DAFF' };
    case 'app':
      return { label: 'App', bg: 'rgba(16,185,129,0.18)', border: '#10B981', color: '#4ADE80' };
    case 'web':
      return { label: 'Web', bg: 'rgba(37,99,235,0.22)', border: '#3B82F6', color: '#93C5FD' };
    case 'kiosk':
      return { label: 'Kiosk', bg: 'rgba(34,211,238,0.14)', border: '#22D3EE', color: '#86DAFF' };
    default:
      return { label: 'Walk-In', bg: 'rgba(68,94,119,0.25)', border: '#445E77', color: '#BDD0E2' };
  }
}

function cleanDisplayNotes(notes) {
  if (!notes || typeof notes !== 'string') return '';
  // Machine tags ([SOURCE:..], [TC:..], arrival-hold and self-action markers)
  // drive badges; the operator sees only the human part of the note.
  return notes
    .replace(/\[(SOURCE|TC):[^\]]+\]/gi, '')
    .replace(/\[Table Break\]\s*/gi, 'Table Break: ')
    .replace(/\[(Arrival Hold Expired|Player Self-Pass|On My Way[^\]]*)\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatCountdownMMSS(remainingMs) {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

const SMS_LABELS = {
  sent: 'Text Sent', delivered: 'Text Delivered', failed: 'Text Failed',
  pending: 'Text Pending', unknown: 'Text Status Unknown', no_phone: 'No Phone On File',
  not_sent: 'Text Not Sent', suppressed: 'Text Suppressed',
};

function roomTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// Only the countdown subscribes to seconds; the board regroups on data or deadline changes.
function CallClock({ expiresAt }) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  const remaining = Date.parse(expiresAt) - now;
  return <time dateTime={expiresAt}>Hold Until {roomTime(expiresAt)} · {now ? formatCountdownMMSS(remaining) : "..."}</time>;
}

function signupGameLabel(entry) {
  return [entry.game_type, entry.stakes].filter(Boolean).join(' ');
}

export default function WaitlistDesk() {
  const club = useConfirmationClub();
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-waitlist-desk'); }, []);

  const [tables, setTables] = useState([]);
  const [waitlists, setWaitlists] = useState([]);
  const [venueGameTypes, setVenueGameTypes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [seatModal, setSeatModal] = useState(null);
  const [callLoading, setCallLoading] = useState(null);
  const [smsStatus, setSmsStatus] = useState(null);
  const [showAddWalkIn, setShowAddWalkIn] = useState(false);
  const [addDefaultSource, setAddDefaultSource] = useState('walk_in');
  const [showTableChanges, setShowTableChanges] = useState(false);
  const [showDemandAdvisor, setShowDemandAdvisor] = useState(false);
  const [showFairnessAudit, setShowFairnessAudit] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showRuleTagsDrawer, setShowRuleTagsDrawer] = useState(false);
  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [selectedGame, setSelectedGame] = useState('');
  const [showMore, setShowMore] = useState(false);
  const [showAudio, setShowAudio] = useState(false);
  const [preferenceCount, setPreferenceCount] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [custom, setCustom] = useState(DEFAULT_CUSTOM);
  const [holdMinutes, setHoldMinutes] = useState(null);
  const [venueProfile, setVenueProfile] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [online, setOnline] = useState(true);
  const [stale, setStale] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const requestNumber = useRef(0);
  const [nowMs, setNowMs] = useState(0);
  const [addGameType, setAddGameType] = useState('');
  const [editGame, setEditGame] = useState(null);
  const [showAddGame, setShowAddGame] = useState(false);
  const [newGameType, setNewGameType] = useState('');
  const [newGameStakes, setNewGameStakes] = useState('');
  const [newGameTable, setNewGameTable] = useState('');
  const [mustMoveData, setMustMoveData] = useState(null);
  const [moveLoading, setMoveLoading] = useState(null);
  const [actionLock, setActionLock] = useState(null);
  const [toast, setToast] = useState(null);

  // Search & Source Filter
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const searchInputRef = useRef(null);
  const initialCustomRef = useRef(null);
  const waitlistsRef = useRef({ desktop: [], mobile: [] });
  const modalOpen = Boolean(seatModal || showAddWalkIn || showAddGame || editGame || showTableChanges || showSettings || showHistory || showFairnessAudit || showRuleTagsDrawer);
  const handleCallRef = useRef(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const showBanner = useCallback((type, text, undoEntry = null) => {
    setSmsStatus({ type, text, undoEntry });
  }, []);

  useEffect(() => {
    if (!smsStatus) return;
    const t = setTimeout(() => setSmsStatus(null), smsStatus.undoEntry ? 7000 : 4000);
    return () => clearTimeout(t);
  }, [smsStatus]);

  const genIdempotencyKey = () => `wl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  // Staff session guard + load settings & venue game types
  useEffect(() => {
    try {
      const session = getStaffSession();
      if (!session) {
        router.replace('/commander/login');
        return;
      }
      const staff = getStaffData();
      if (staff?.venue_name) setVenueName(staff.venue_name);
    } catch (e) {
      console.warn('[App] Handled exception:', e?.message || e);
    }

    const controller = new AbortController();
    (async () => {
      try {
        const [setRes, gtRes] = await Promise.all([
          commanderFetch('/api/commander/settings', { signal: controller.signal }).catch(() => null),
          commanderFetch('/api/commander/game-types', { signal: controller.signal }).catch(() => null)
        ]);
        if (setRes) {
          const json = await setRes.json().catch(() => ({}));
          const settingsPayload = apiData(json);
          if (json.success && settingsPayload.desk_customization) {
            setCustom(prev => ({
              ...prev,
              ...normalizeSdColors(apiData(json).desk_customization, DESK_COLOR_KEYS)
            }));
          }
          if (json.success) setVenueProfile(settingsPayload.venue_profile || null);
        }
        if (gtRes) {
          const gtJson = await gtRes.json().catch(() => ({}));
          const gtPayload = apiData(gtJson);
          const list = Array.isArray(gtJson.data)
            ? gtJson.data
            : (Array.isArray(gtPayload.game_types) ? gtPayload.game_types : []);
          if (gtJson.success && Array.isArray(list)) {
            setVenueGameTypes(list);
          }
        }
      } catch (e) {
        if (e?.name !== 'AbortError') console.warn(e);
      }
    })();
    return () => controller.abort();
  }, [router]);

  const saveCustomization = async (newCustom) => {
    setCustom(newCustom);
    try {
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ desk_customization: newCustom })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setToast({ type: 'error', text: extractApiError(json, 'Failed To Save Customization') });
      }
    } catch (err) {
      console.warn('Failed to save customization:', err);
      setToast({ type: 'error', text: 'Failed To Save Customization. Please Try Again.' });
    }
  };

  // P0-3: Upload via commanderFetch('/api/commander/settings/logo') as base64 JSON (works for PIN staff!)
  const handleUploadDeskLogo = async (file) => {
    const base64Data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const idx = result.indexOf(',');
        resolve(idx >= 0 ? result.slice(idx + 1) : result);
      };
      reader.onerror = () => reject(new Error('Failed To Read Image File'));
      reader.readAsDataURL(file);
    });
    const res = await commanderFetch('/api/commander/settings/logo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: base64Data,
        filename: file.name || 'logo.png',
        contentType: file.type || 'image/png',
      }),
    });
    const json = await res.json().catch(() => ({}));
    const uploadedUrl = apiData(json).club_logo_url || json.url;
    if (res.ok && json.success && uploadedUrl) {
      return { ok: true, url: uploadedUrl };
    }
    return { ok: false, error: `Upload Failed: ${extractApiError(json, `Request Failed (${res.status})`)}` };
  };

  const fetchData = useCallback(async (signal) => {
    const request = ++requestNumber.current;
    try {
      const staffData = getStaffData();
      const vid = staffData?.venue_id || '';
      if (!vid || !getStaffSession()) {
        setAccessDenied(true);
        setLoading(false);
        return;
      }
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const [tabRes, wlRes, mmRes] = await Promise.all([
        commanderFetch(`/api/commander/tables?venue_id=${vid}`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/waitlist?venue_id=${vid}&include_call_delivery=1`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/games/must-move-status?venue_id=${vid}`, fetchOpts).catch(() => null)
      ]);

      const tabJson = tabRes ? await tabRes.json().catch(() => ({})) : { success: false };
      const wlJson = wlRes ? await wlRes.json().catch(() => ({})) : { success: false };
      const mmJson = mmRes ? await mmRes.json().catch(() => ({})) : { success: false };

      if (request !== requestNumber.current || fetchOpts.signal?.aborted) return;
      if ([401, 403].includes(wlRes?.status)) {
        setAccessDenied(true);
        setWaitlists([]);
        setTables([]);
        setMustMoveData(null);
        setSeatModal(null);
        setSelectedPlayer(null);
        setShowAddWalkIn(false);
      } else if (wlRes?.ok && wlJson.success) {
        setAccessDenied(false);
      }
      if (!wlRes?.ok || !wlJson.success) {
        setLoadError(extractApiError(wlJson, 'Could Not Refresh The Waitlist.'));
      } else if (!tabRes?.ok || !tabJson.success) {
        setLoadError(extractApiError(tabJson, 'Could Not Refresh The Tables.'));
      } else if (!mmRes?.ok || !mmJson.success) {
        setLoadError(extractApiError(mmJson, 'Could Not Refresh Must-Move Games.'));
      } else {
        setLoadError(null);
        setUpdatedAt(new Date().toISOString());
        setStale(false);
      }

      if (tabJson.success) {
        const tabPayload = apiData(tabJson);
        const nextTables = Array.isArray(tabPayload.tables)
          ? tabPayload.tables
          : (Array.isArray(tabJson.data) ? tabJson.data : []);
        setTables(nextTables);
      }
      if (mmJson.success && mmJson.data) {
        setMustMoveData(mmJson.data);
      }
      if (wlJson.success) {
        const entries = Array.isArray(wlJson.data) ? wlJson.data : [];
        setWaitlists(entries);
        setNowMs(Date.now());
        setHoldMinutes(Number(wlJson.hold_minutes) > 0 ? Number(wlJson.hold_minutes) : null);
      }
    } catch (err) {
      if (request === requestNumber.current && err?.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Network Error Loading Waitlist Desk');
      }
    } finally {
      if (request === requestNumber.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchData(controller.signal);
    const onNetwork = () => setOnline(navigator.onLine);
    onNetwork();
    window.addEventListener('online', onNetwork);
    window.addEventListener('offline', onNetwork);
    const interval = setInterval(() => fetchData(controller.signal), 30000);
    return () => {
      controller.abort();
      clearInterval(interval);
      window.removeEventListener('online', onNetwork);
      window.removeEventListener('offline', onNetwork);
    };
  }, [fetchData]);

  const [venueId] = useState(() => getVenueId());
  const publicAccess = usePublicWaitlistAccess(venueId, venueProfile);
  const sync = useCommanderSync(venueId, () => fetchData(), { entities: ['waitlist', 'tables', 'games'] });

  useEffect(() => {
    const now = Date.now();
    const deadlines = waitlists.map(row => Date.parse(row?.call_expires_at || row?.hold_expires_at)).filter(at => at > nowMs);
    if (!deadlines.length) return;
    const timer = setTimeout(() => {
      setNowMs(Date.now());
      fetchData();
    }, Math.max(0, Math.min(...deadlines) - now));
    return () => clearTimeout(timer);
  }, [waitlists, nowMs, fetchData]);

  useEffect(() => {
    if (!updatedAt) return;
    // Two missed 30-second reads make even a connected but unresponsive board stale.
    const timeout = setTimeout(() => setStale(true), Math.max(0, Date.parse(updatedAt) + 60000 - Date.now()));
    return () => clearTimeout(timeout);
  }, [updatedAt]);

  useEffect(() => {
    if (!seatModal) return;
    const row = waitlists.find(entry => entry.id === seatModal.id);
    const deadline = Date.parse(row?.call_expires_at || row?.hold_expires_at);
    if (!row || deadline <= nowMs) setSeatModal(null);
  }, [seatModal, waitlists, nowMs]);

  // Keyboard shortcuts: '/' Focus Search, 'Escape' Close Modals (reverting live settings preview)
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (e.key === 'Escape') {
        setSeatModal(null);
        setShowAddWalkIn(false);
        setShowAddGame(false);
        setEditGame(null);
        if (initialCustomRef.current) {
          setCustom(initialCustomRef.current);
          initialCustomRef.current = null;
        }
        setShowSettings(false);
        setShowTableChanges(false);
        setShowFairnessAudit(false);
        setShowHistory(false);
        setShowRuleTagsDrawer(false);
        setSelectedPlayer(null);
        setShowMore(false);
        return;
      }
      if (accessDenied || modalOpen || e.target?.closest?.('[role="dialog"], [aria-modal="true"]')) return;
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (String(e.key || '').toLowerCase() === 'n') {
        e.preventDefault();
        setAddDefaultSource('walk_in');
        setAddGameType('');
        setShowAddWalkIn(true);
      } else if (String(e.key || '').toLowerCase() === 'c') {
        const queue = window.matchMedia('(max-width: 700px)').matches
          ? waitlistsRef.current.mobile : waitlistsRef.current.desktop;
        const nextWaiting = queue?.find((w) => w.status === 'waiting');
        if (nextWaiting && handleCallRef.current) {
          e.preventDefault();
          handleCallRef.current(nextWaiting);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen, accessDenied]);

  // ── ACTION HANDLERS (All parse JSON BEFORE checking !res.ok) ─────
  const handleCall = async (entry) => {
    if (actionLock) return;
    setActionLock(entry.id);
    setCallLoading(entry.id);
    setSelectedPlayer(null);
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${entry.id}/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-idempotency-key': genIdempotencyKey() },
        body: JSON.stringify({ notify_sms: true, notify_push: true })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', extractApiError(json, `Call Failed (${res.status})`));
        await fetchData();
        return;
      }
      const callPayload = apiData(json);
      const nextCount = callPayload.call_count || ((entry.call_count || 0) + 1);
      setWaitlists(prev => prev.map(e => e.id === entry.id
        ? { ...e, ...callPayload.entry, status: 'called', call_count: nextCount,
            call_delivery: callPayload.call_delivery || { sms_status: entry.player_phone ? 'unknown' : 'no_phone' } }
        : e));
      showBanner('sent', `${titleCase(entry.player_name)} Called`);
      playSeatCall();
      triggerAnnounceSeatReady(
        {
          playerName: entry.player_name,
          gameLabel: `${String(entry.game_type || '').toUpperCase()} ${entry.stakes || ''}`.trim(),
          stakes: entry.stakes
        },
        { playChime: false }
      );
      busEmit.waitlistPlayerCalled(entry.player_name, entry.game_type);
      await fetchData();
      broadcastChange('waitlist');
      busEmit.screenFlash('#1981EC', 300);
    } catch (err) {
      console.warn('Call error:', err);
      showBanner('none', 'Seat Call Status Unconfirmed');
      await fetchData();
    } finally {
      setCallLoading(null);
      setActionLock(null);
    }
  };
  handleCallRef.current = handleCall;

  const retryText = async (entry) => {
    const delivery = entry.call_delivery;
    if (actionLock || !delivery?.retryable || !delivery.retry_key) return;
    setActionLock(entry.id);
    const setRetryOutcome = status => setWaitlists(rows => rows.map(row => row.id === entry.id &&
      row.call_delivery?.notification_id === delivery.notification_id
      ? { ...row, call_delivery: { ...delivery, sms_status: status, retryable: false } } : row));
    setRetryOutcome('pending');
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${entry.id}/retry-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notification_id: delivery.notification_id, retry_key: delivery.retry_key }),
      });
      const json = await res.json().catch(() => ({}));
      const status = res.ok && json.success ? apiData(json)?.sms_status : 'unknown';
      setRetryOutcome(SMS_LABELS[status] ? status : 'unknown');
      if (!res.ok || !json.success) showBanner('none', extractApiError(json, 'Could Not Retry Text'));
    } catch {
      setRetryOutcome('unknown');
      showBanner('none', 'Text Retry Status Unknown');
    } finally {
      await fetchData();
      setActionLock(null);
    }
  };

  const handleHoldExtend = async (entry, extraMinutes = 5) => {
    if (actionLock || !entry.call_expires_at) return;
    setActionLock(entry.id);
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'extend_call', expected_call_expires_at: entry.call_expires_at })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', extractApiError(json, 'Failed To Extend Hold'));
        await fetchData();
        return;
      }
      await fetchData();
      showBanner('sent', `Hold Extended +${extraMinutes}m For ${titleCase(entry.player_name)}`);
      broadcastChange('waitlist');
    } catch (err) {
      console.warn('Hold error:', err);
      showBanner('none', 'Network Error Extending Hold');
    } finally {
      setActionLock(null);
    }
  };

  const handleNoShow = async (entry) => {
    if (actionLock) return;
    setActionLock(entry.id);
    setSelectedPlayer(null);
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'no_show' })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', extractApiError(json, 'Failed To Mark No-Show'));
        return;
      }
      setWaitlists(prev => prev.filter(e => e.id !== entry.id));
      showBanner('none', `${titleCase(entry.player_name)} Marked No-Show`, entry);
      broadcastChange('waitlist');
    } catch (err) {
      console.warn('No-show error:', err);
      showBanner('none', 'Network Error Marking No-Show');
    } finally {
      setActionLock(null);
    }
  };

  const handleUndoNoShow = async (entry) => {
    if (!entry?.id) return;
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'waiting' })
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success) {
        setSmsStatus(null);
        setToast({ type: 'success', text: `${titleCase(entry.player_name)} Restored To Waitlist` });
        await fetchData();
        broadcastChange('waitlist');
      }
    } catch (err) {
      console.warn('Undo no-show error:', err);
    }
  };

  const handleSeat = async (entry, tableObj, seatNumber, { moveExisting = false } = {}) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (actionLock) return;
    const tableNumber = typeof tableObj === 'object' ? tableObj.table_number : tableObj;
    const tableId = typeof tableObj === 'object' ? tableObj.id : undefined;
    setActionLock(entry.id);
    try {
      const res = await commanderFetch('/api/commander/waitlist/seat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-idempotency-key': genIdempotencyKey() },
        body: JSON.stringify({
          waitlist_id: entry.id,
          table_number: tableNumber,
          table_id: tableId,
          seat_number: seatNumber,
          clear_other_lists: true,
          ...(moveExisting ? { move_existing: true } : {})
        })
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 409 && json?.error?.code === 'PLAYER_ALREADY_SEATED' && json.error.table_number && !moveExisting) {
        // One player, one seat: offer to move them instead of seating twice.
        requestConfirm(
          `${extractApiError(json, 'Player Is Already Seated')}. Move Them To Table ${tableNumber} Seat ${seatNumber}? If This Is A Different Person, Cancel And Add A Last Initial Or Phone Number.`,
          () => handleSeat(entry, tableObj, seatNumber, { moveExisting: true }),
          { confirmLabel: 'Move Player', cancelLabel: 'Cancel', variant: 'info' }
        );
        return;
      }
      if (!res.ok || !json.success) {
        showBanner('none', `Seat Failed: ${extractApiError(json, `Request Failed (${res.status})`)}`);
        await fetchData();
        return;
      }
      const seatPayload = apiData(json);
      const otherLists = seatPayload.other_lists;
      const removed = otherLists?.removed || [];
      const remaining = otherLists?.remaining || [];
      const removedIds = new Set([entry.id, ...removed.map(row => row.id)]);
      setWaitlists(prev => prev.filter(row => !removedIds.has(row.id)));
      setSeatModal(null);
      setSelectedPlayer(null);
      busEmit.waitlistPlayerSeated(entry.player_name, tableNumber, seatNumber);
      busEmit.celebration('confetti');
      const result = [`${titleCase(entry.player_name)} Seated At Table ${tableNumber} Seat ${seatNumber}`];
      if (removed.length) result.push(`Removed From ${removed.map(signupGameLabel).join(', ')}`);
      if (remaining.length) result.push(`Still On ${remaining.map(signupGameLabel).join(', ')}`);
      if (!otherLists?.confirmed) result.push('Other Lists Unconfirmed');
      if (otherLists?.confirmed && !removed.length && !remaining.length) result.push('No Other Lists');
      showBanner('sent', result.join(' · '));
      await fetchData();
      broadcastChange('waitlist');
      broadcastChange('tables');
    } catch (err) {
      console.warn('Seat error:', err);
      showBanner('none', `Seat Failed: ${err?.message || 'Network Error'}`);
      await fetchData();
    } finally {
      setActionLock(null);
    }
  };

  const handlePass = async (entry) => {
    if (actionLock) return;
    setActionLock(entry.id);
    setSelectedPlayer(null);
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${entry.id}/pass`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-idempotency-key': genIdempotencyKey() }
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', `Pass Failed: ${extractApiError(json, `Request Failed (${res.status})`)}`);
        await fetchData();
        return;
      }
      const remaining = apiData(json).passes_remaining;
      showBanner(
        'sent',
        `${titleCase(entry.player_name)} Passed To Bottom${typeof remaining === 'number' ? ` (${remaining} Left)` : ''}`
      );
      await fetchData();
      broadcastChange('waitlist');
    } catch (err) {
      console.warn('Pass error:', err);
      setToast({ type: 'error', text: 'Action Failed: Pass. Please Try Again.' });
      await fetchData();
    } finally {
      setActionLock(null);
    }
  };

  const handleRemove = async (entry) => {
    if (actionLock) return;
    setActionLock(entry.id);
    setSelectedPlayer(null);
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
        method: 'DELETE',
        headers: { 'x-idempotency-key': genIdempotencyKey() }
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', `Remove Failed: ${extractApiError(json, `Request Failed (${res.status})`)}`);
        await fetchData();
        return;
      }
      setWaitlists(prev => prev.filter(e => e.id !== entry.id));
      busEmit.screenShake('light');
      pushUndoAction({
        label: `Removed ${titleCase(entry.player_name)} From ${String(entry.game_type || 'Waitlist').toUpperCase()} ${entry.stakes || ''}`.trim(),
        detail: 'Tap Undo Within 15s To Restore To Waitlist',
        onUndo: async () => {
          // The remove is a soft remove, so Undo puts the SAME row back:
          // original join time and place in line, not a new entry at the back.
          const restore = await resilientWrite(
            `/api/commander/waitlist/${entry.id}`,
            { method: 'PATCH', body: { status: 'waiting' } },
            { actionType: 'waitlist_update', label: `Restore ${entry.player_name}` }
          );
          if (restore.ok) {
            await fetchData();
            broadcastChange('waitlist');
            return true;
          }
          return false;
        },
      });
      await fetchData();
      broadcastChange('waitlist');
    } catch (err) {
      console.warn('Remove error:', err);
      setToast({ type: 'error', text: 'Action Failed: Remove. Please Try Again.' });
      await fetchData();
    } finally {
      setActionLock(null);
    }
  };

  const handleCheckIn = async (entry) => {
    if (actionLock) return;
    setActionLock(entry.id);
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ checked_in_at: new Date().toISOString() })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', `Check-In Failed: ${extractApiError(json, `Request Failed (${res.status})`)}`);
      } else {
        showBanner('sent', `${titleCase(entry.player_name)} Marked Arrived`);
      }
      setSelectedPlayer(null);
      await fetchData();
      broadcastChange('waitlist');
    } catch (err) {
      console.warn(err);
      showBanner('none', 'Check-In Failed: Network Error');
    } finally {
      setActionLock(null);
    }
  };

  // Up/Down Priority Reorder within the same sort tier of a game column
  const sameSortTier = (a, b) =>
    Boolean(a && b) &&
    (a.status === 'called') === (b.status === 'called') &&
    (resolveEntrySource(a) === 'table_change') === (resolveEntrySource(b) === 'table_change');

  const handleReorder = async (entry, direction, listInColumn) => {
    if (actionLock || !entry?.id) return;
    if (Array.isArray(listInColumn) && direction !== 'top') {
      const idx = listInColumn.findIndex(e => e.id === entry.id);
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (idx < 0 || swapIdx < 0 || swapIdx >= listInColumn.length) return;
      const neighbor = listInColumn[swapIdx];
      if (!sameSortTier(entry, neighbor)) return;
    }

    setActionLock(entry.id);
    try {
      const res = await commanderFetch('/api/commander/waitlist/reorder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entry_id: entry.id, direction })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', extractApiError(json, 'Failed To Reorder Player'));
        return;
      }
      const dirLabel = direction === 'top' ? 'To Top' : direction === 'up' ? 'Up' : 'Down';
      showBanner('sent', `${titleCase(entry.player_name)} Moved ${dirLabel}`);
      await fetchData();
      broadcastChange('waitlist');
    } catch (err) {
      console.warn('Reorder error:', err);
      showBanner('none', 'Network Error Reordering Waitlist');
    } finally {
      setActionLock(null);
    }
  };

  const handleAddWalkIn = async (playerData, attempts) => {
    const results = await Promise.all(attempts.map(async ({ label, id }) => {
      const { gameType, stakes } = parseGameLabel(label);
      try {
        const result = await resilientWrite('/api/commander/waitlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-idempotency-key': id },
          body: {
            venue_id: venueId, client_entry_id: id, game_type: gameType, stakes,
            player_name: playerData.player_name, player_phone: playerData.phone || null,
            signup_method: playerData.signup_method, notes: playerData.notes,
          },
        }, { actionType: 'waitlist_join', label: `Add ${playerData.player_name} (${label})` });
        const status = result.queuedOffline ? 'Queued Offline' : (result.ok && result.data?.success ? 'Added' : 'Failed');
        return { label, id, status, error: result.error };
      } catch {
        return { label, id, status: 'Failed', error: 'Could Not Confirm Signup' };
      }
    }));
    const added = results.filter(result => result.status === 'Added');
    if (added.length) {
      busEmit.waitlistPlayerAdded(playerData.player_name, added.map(r => r.label).join(', '));
      await fetchData();
      broadcastChange('waitlist');
    }
    if (results.length === 1 && results[0].status === 'Added' && !playerData.partial) {
      showBanner('sent', `${titleCase(playerData.player_name)} Added To ${results[0].label}`);
      setShowAddWalkIn(false);
    }
    return results;
  };

  // ── RENAME GAME (P0-6: updates BOTH waitlist rows AND custom.gameTypes, surfacing any PATCH failure) ──
  const handleRenameGame = async () => {
    if (!editGame) return;
    const { oldLabel, gameType, stakes } = editGame;
    const newGameType = (gameType || '').trim().toUpperCase();
    const newStakes = (stakes || '').trim();
    if (!newGameType || !newStakes) return;

    const { gameType: oldGameType, stakes: oldStakes } = parseGameLabel(oldLabel);
    const newLabel = `${newGameType} ${newStakes}`;

    if (newGameType === oldGameType && normStakes(newStakes) === normStakes(oldStakes) && newStakes === oldStakes) {
      setEditGame(null);
      return;
    }

    try {
      const entriesToUpdate = waitlists.filter(w =>
        (w.game_type || '').toUpperCase() === oldGameType &&
        normStakes(w.stakes) === normStakes(oldStakes) &&
        (w.status === 'waiting' || w.status === 'called')
      );
      const renameResults = await Promise.all(entriesToUpdate.map(entry =>
        commanderFetch(`/api/commander/waitlist/${entry.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ game_type: newGameType, stakes: newStakes })
        }).then(async r => {
          const j = await r.json().catch(() => ({}));
          return { ok: r.ok && j.success !== false, error: extractApiError(j, `Failed (${r.status})`) };
        })
      ));

      const failedRenames = renameResults.filter(r => !r.ok);
      if (failedRenames.length > 0) {
        setToast({
          type: 'error',
          text: `Failed To Rename ${failedRenames.length} Of ${entriesToUpdate.length} Entries: ${failedRenames[0].error}`
        });
        await fetchData();
        return;
      }

      // Update custom.gameTypes so old empty column does NOT stay orphaned
      if (Array.isArray(custom.gameTypes) && custom.gameTypes.length > 0) {
        const replaced = custom.gameTypes.map(lbl => lbl === oldLabel ? newLabel : lbl);
        const deduped = [...new Set(replaced)];
        await saveCustomization({ ...custom, gameTypes: deduped });
      }

      setEditGame(null);
      await fetchData();
      broadcastChange('waitlist');
      showBanner('sent', `Renamed ${oldLabel} To ${newLabel}`);
    } catch (err) {
      console.warn('Rename game error:', err);
      setToast({ type: 'error', text: 'Action Failed: Rename Game. Please Try Again.' });
    }
  };

  // ── ADD GAME (P0-6: opens commander_games on existing table if table already exists) ──
  const handleAddGame = async () => {
    const gt = (newGameType || '').trim().toUpperCase();
    const st = (newGameStakes || '').trim();
    const tn = (newGameTable || '').trim();
    if (!gt || !st) return;
    const label = `${gt} ${st}`;

    const updatedGameTypes = [...new Set([...(custom.gameTypes || []), label])];
    await saveCustomization({ ...custom, gameTypes: updatedGameTypes });

    if (tn) {
      try {
        const staffData = getStaffData();
        const tableNumInt = parseInt(tn, 10);
        let existingTable = tables.find(t => Number(t.table_number) === tableNumInt);

        if (!existingTable) {
          const tRes = await commanderFetch('/api/commander/tables', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              venue_id: staffData?.venue_id,
              table_number: tableNumInt || tn,
              table_name: `Table ${tn}`,
              game_type: gt,
              stakes: st
            })
          });
          const tJson = await tRes.json().catch(() => ({}));
          if (tRes.ok && tJson.success) {
            const tPayload = apiData(tJson);
            existingTable = tPayload.table || tPayload;
          } else {
            setToast({ type: 'error', text: extractApiError(tJson, `Could Not Create Table ${tn}`) });
          }
        }

        if (existingTable?.id) {
          const gRes = await commanderFetch('/api/commander/games', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              venue_id: staffData?.venue_id,
              table_id: existingTable.id,
              game_type: gt.toLowerCase(),
              stakes: st,
              max_players: existingTable.max_seats || 9
            })
          });
          const gJson = await gRes.json().catch(() => ({}));
          if (!gRes.ok || !gJson.success) {
            setToast({ type: 'error', text: extractApiError(gJson, `Table ${tn} Linked To Board`) });
          }
        }
      } catch (err) {
        console.warn('Add Game table error:', err);
      }
    }

    await fetchData();
    setNewGameType('');
    setNewGameStakes('');
    setNewGameTable('');
    setShowAddGame(false);
    broadcastChange('waitlist');
    broadcastChange('tables');
  };

  // ── REMOVE GAME (callback-safe ConfirmDialog, no native confirm) ──
  const handleRemoveGame = (gameLabel) => {
    requestConfirm(
      `Remove "${gameLabel}" And All Active Waitlist Entries For This Game?`,
      async () => {
        try {
          const { gameType, stakes } = parseGameLabel(gameLabel);
          const entriesToDelete = waitlists.filter(w =>
            (w.game_type || '').toUpperCase() === gameType &&
            normStakes(w.stakes) === normStakes(stakes) &&
            (w.status === 'waiting' || w.status === 'called')
          );
          await Promise.all(entriesToDelete.map(entry =>
            commanderFetch(`/api/commander/waitlist/${entry.id}`, { method: 'DELETE' })
              .then(async r => {
                const j = await r.json().catch(() => ({}));
                if (!r.ok || !j.success) throw new Error(extractApiError(j, 'Delete Failed'));
              })
          ));
          const updatedGameTypes = (custom.gameTypes || []).filter(g => g !== gameLabel);
          await saveCustomization({ ...custom, gameTypes: updatedGameTypes });
          setEditGame(null);
          await fetchData();
          broadcastChange('waitlist');
          showBanner('sent', `Removed ${gameLabel}`);
        } catch (err) {
          console.warn('Remove game error:', err);
          setToast({ type: 'error', text: 'Action Failed: Remove Game. Please Try Again.' });
        }
      },
      { confirmLabel: 'Remove Game', cancelLabel: 'Cancel', variant: 'danger' }
    );
  };

  // ── MOVE MUST-MOVE PLAYER FROM DESK ──
  const handleMoveMustMove = async (mmGame, targetGame) => {
    if (moveLoading || !mmGame || !targetGame) return;
    const player = mmGame.seats?.[0];
    const targetSeat = targetGame.open_seats?.[0];
    if (!player || !targetSeat) {
      showBanner('none', 'Refresh The Tables And Review The Player And Open Seat.');
      return;
    }
    const intent = { must_move_game_id: mmGame.id, target_game_id: targetGame.id, seat_id: player.id, target_seat_number: targetSeat,
      expected: { seated_at: player.seated_at || null, player_id: player.player_id || null, player_name: player.player_name || null } };
    const requestId = floorOperationKey(venueId, 'move', intent);
    setMoveLoading(mmGame.id);
    try {
      const res = await commanderFetch('/api/commander/games/must-move-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...intent, request_id: requestId })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', extractApiError(json, `Move Failed (${res.status})`));
        return;
      }
      finishFloorOperation(venueId, 'move');
      showBanner('sent', apiData(json)?.message || 'Player Moved');
      await fetchData();
      broadcastChange('games');
      broadcastChange('tables');
    } catch (err) {
      console.warn('Desk must-move error:', err);
      showBanner('none', 'Network Error Moving Player');
    } finally {
      setMoveLoading(null);
    }
  };

  // ── FILTER & GROUP WITH NORMALIZED STAKES ───────────────────────
  const activeWaitlist = waitlists.filter(w => {
    if (!w || !['waiting', 'called'].includes(w.status)) return false;
    const expiresAt = Date.parse(w.status === 'called' ? w.call_expires_at : w.hold_expires_at);
    return !Number.isFinite(expiresAt) || expiresAt > nowMs;
  });

  // Dedicated Table Change queue entries (FIFO sorted)
  const tableChangeEntries = activeWaitlist
    .filter(w => resolveEntrySource(w) === 'table_change')
    .sort((a, b) => {
      const posA = a.position ?? 9999;
      const posB = b.position ?? 9999;
      if (posA !== posB) return posA - posB;
      return new Date(a.created_at) - new Date(b.created_at);
    });

  const searchLower = searchQuery.trim().toLowerCase();
  const searchDigits = /^[\d\s()+.-]+$/.test(searchLower) ? searchLower.replace(/\D/g, '') : '';
  const matchesFilter = w => {
    const src = resolveEntrySource(w);
    if (sourceFilter !== 'all' && src !== sourceFilter) return false;
    if (searchLower) {
      const nameMatch = String(w.player_name || '').toLowerCase().includes(searchLower);
      const phone = String(w.player_phone || '');
      const phoneMatch = phone.includes(searchLower) || (searchDigits && phone.replace(/\D/g, '').includes(searchDigits));
      const noteMatch = String(w.notes || '').toLowerCase().includes(searchLower);
      if (!nameMatch && !phoneMatch && !noteMatch) return false;
    }
    return true;
  };

  // Canonicalize column keys by normalized (game_type + stakes) so "$1/$3" and "1/3" merge cleanly!
  const canonicalLabelByNormKey = {};
  const waitlistByGame = {};
  const ensureColumn = (rawLabel) => {
    const { gameType: gt, stakes: st } = parseGameLabel(rawLabel);
    if (!gt) return null;
    const normKey = `${gt}|${normStakes(st)}`;
    if (!canonicalLabelByNormKey[normKey]) {
      canonicalLabelByNormKey[normKey] = st ? `${gt} ${st}` : gt;
    }
    const label = canonicalLabelByNormKey[normKey];
    if (!waitlistByGame[label]) waitlistByGame[label] = [];
    return label;
  };

  if (Array.isArray(custom.gameTypes)) {
    custom.gameTypes.forEach(label => ensureColumn(label));
  }
  tables.forEach(t => {
    if (!t || t.is_active === false || t.status === 'maintenance') return;
    const games = Array.isArray(t.commander_games) ? t.commander_games : [];
    const activeGame = games.find(g => g && g.status !== 'closed') || games[0];
    const gameType = (t.game_type || t.current_game_type || activeGame?.game_type || '').toUpperCase();
    const stakes = (t.stakes || t.current_stakes || activeGame?.stakes || '').trim();
    if (!gameType) return;
    ensureColumn(stakes ? `${gameType} ${stakes}` : gameType);
  });
  activeWaitlist.forEach(w => {
    const gt = (w.game_type || 'NLH').toUpperCase();
    const st = (w.stakes || '').trim();
    const label = ensureColumn(st ? `${gt} ${st}` : gt);
    if (label) waitlistByGame[label].push(w);
  });

  // Sort entries in each column: Called first, then Table Change priority, then position, then created_at
  Object.values(waitlistByGame).forEach(entries => {
    entries.sort((a, b) => {
      if (a.status === 'called' && b.status !== 'called') return -1;
      if (b.status === 'called' && a.status !== 'called') return 1;
      const aTc = resolveEntrySource(a) === 'table_change';
      const bTc = resolveEntrySource(b) === 'table_change';
      if (aTc && !bTc) return -1;
      if (bTc && !aTc) return 1;
      const posA = a.position ?? 9999;
      const posB = b.position ?? 9999;
      if (posA !== posB) return posA - posB;
      return new Date(a.created_at) - new Date(b.created_at);
    });
  });

  const mmGroups = Array.isArray(mustMoveData?.must_move_groups) ? mustMoveData.must_move_groups : [];
  const tableRoles = new Map();
  for (const group of mmGroups) {
    const chain = Array.isArray(group?.chain) ? group.chain : [];
    const feeders = chain.filter(game => game.is_must_move && game.move_target_game_id);
    if (!feeders.length) continue;
    if (group.main?.table_number != null) tableRoles.set(String(group.main.table_number), 'Main');
    for (const feeder of feeders) {
      if (feeder.table_number != null) tableRoles.set(String(feeder.table_number), 'Feeder');
    }
  }

  const getTableNums = (gameLabel) => {
    const { gameType, stakes: rawStakes } = parseGameLabel(gameLabel);
    const cleanStakes = normStakes(rawStakes);
    return tables
      .filter(t => {
        if (!t || t.is_active === false || t.status === 'maintenance') return false;
        const games = Array.isArray(t.commander_games) ? t.commander_games : [];
        const activeGame = games.find(g => g && g.status !== 'closed') || games[0];
        const tGame = (t.game_type || t.current_game_type || activeGame?.game_type || '').toUpperCase();
        const tStakes = normStakes(t.stakes || t.current_stakes || activeGame?.stakes || '');
        return tGame === gameType && tStakes === cleanStakes;
      })
      .map(t => t.table_number)
      .sort((a, b) => a - b);
  };

  const breakTables = tables
    .filter(t => t && (t.status === 'break' || t.status === 'dealer_break'))
    .map(t => t.table_number)
    .sort((a, b) => a - b);

  const activeTables = tables.filter(t => t && t.is_active !== false && t.status !== 'maintenance');
  const totalWaiting = activeWaitlist.filter(w => w.status === 'waiting').length;
  const totalCalled = activeWaitlist.filter(w => w.status === 'called').length;

  const filtering = Boolean(searchLower || sourceFilter !== 'all');
  const allGames = Object.entries(waitlistByGame);
  const gameEntries = filtering
    ? allGames.map(([label, entries]) => [label, entries.filter(matchesFilter)]).filter(([, entries]) => entries.length)
    : allGames;
  const mobileGame = gameEntries.some(([label]) => label === selectedGame) ? selectedGame : gameEntries[0]?.[0];
  waitlistsRef.current = {
    desktop: gameEntries.flatMap(([, entries]) => entries),
    mobile: gameEntries.find(([label]) => label === mobileGame)?.[1] || [],
  };
  const openAddPlayer = (label = '', source = 'walk_in') => {
    setAddGameType(label);
    setAddDefaultSource(source);
    setShowAddWalkIn(true);
  };
  const c = custom;
  const headerGradient = `linear-gradient(180deg, ${lighten(c.headerColor, 15)}, ${c.headerColor}, ${darken(c.headerColor, 25)})`;
  const headerBorderBottom = `2px solid ${darken(c.headerColor, 30)}`;

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', background: '#040D18', padding: '16px' }}>
        <div style={{ maxWidth: 900, margin: '0 auto' }}>
          <div style={{ background: '#132A42', height: 24, width: 200, borderRadius: 6, marginBottom: 16 }} />
          <SkeletonDark variant="stat-cards" count={3} />
          <div style={{ marginTop: 16 }}>
            <SkeletonDark variant="waitlist" rows={8} />
          </div>
        </div>
      </div>
    );
  }

  if (accessDenied) {
    return (
      <section role="alert" className="cmd-sd-panel" style={{ padding: 16 }}>
        <p>Staff Waitlist Access Required</p>
        <button type="button" onClick={() => fetchData()}>Retry</button>
      </section>
    );
  }

  return (
    <>
      <SEOHead title="The Board - Poker Waiting List" noindex={true} />
      <div className="wl-desk"
        style={{ minHeight: '100vh', background: c.bgColor, color: c.textColor, fontFamily: "var(--font-inter), 'Segoe UI', sans-serif", display: 'flex', flexDirection: 'column' }}>

        {/* ═══ TOP BAR ═══ */}
        <PageHelp
          title="Waitlist Desk"
          summary="The Podium Screen. Add A Player To A Game's List, Call The Next Player When A Seat Opens, And Tap An Open Seat To Seat Them. The Wait Shown To Players Comes From How Fast Seats Have Been Opening In This Room. A Mistaken Seat Or Removal Can Be Undone For A Few Seconds."
        />
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '4px 12px', padding: '8px 16px', borderBottom: `2px solid ${c.borderColor}44`, background: c.cardBgColor }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '0 1 auto', minWidth: 0 }}>
            <button type="button" onClick={() => router.back()} aria-label="Go Back" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '6px', display: 'flex', alignItems: 'center' }}>
              <ArrowLeft size={18} color={c.accentColor} />
            </button>
            {c.logoUrl && <img src={c.logoUrl} alt="Club Logo" style={{ height: '56px', width: 'auto', borderRadius: '6px', objectFit: 'contain' }} loading="lazy" />}
            <span style={{ fontSize: '20px', fontWeight: 700, color: c.accentColor, letterSpacing: '0.5px', textTransform: 'uppercase', maxWidth: 'min(240px, 46vw)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {venueName || 'Poker Room'}
            </span>
          </div>
          <span className="wl-sync" role="status">
            {!online ? 'Offline' : loadError || stale ? 'Updates Paused' : sync.status === 'live' ? 'Live' : 'Reconnecting'}
            {updatedAt && <> · Last Update <time dateTime={updatedAt}>{roomTime(updatedAt)}</time></>}
            {' · '}{publicAccess === 'join' ? 'Players Can Join Online' : publicAccess === 'view' ? 'Players Can View Online' : 'Join At Desk'}
          </span>
          <span className="wl-summary">{totalWaiting} Waiting · {totalCalled} Called · {allGames.length} Games</span>
        </div>

        <div className="wl-toolbar" role="group" aria-label="Waitlist Controls">
          <label className="wl-search">
            <Search size={16} aria-hidden="true" />
            <input ref={searchInputRef} type="search" aria-label="Search Waitlist Players"
              placeholder="Search Player Or Phone" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </label>
          <select aria-label="Source Filter" value={sourceFilter} onChange={e => setSourceFilter(e.target.value)}>
            {SOURCE_FILTERS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
          <button className="wl-primary" type="button" onClick={() => openAddPlayer()}><UserPlus size={16} />Add Player</button>
          <button type="button" onClick={() => setShowTableChanges(true)}><ArrowRightLeft size={16} />Table Changes{preferenceCount !== null && ` (${tableChangeEntries.length + preferenceCount})`}</button>
          <button type="button" aria-expanded={showMore} aria-controls="wl-tools" onClick={() => setShowMore(v => !v)}>More</button>
        </div>
        {showMore && (
          <div id="wl-tools" className="wl-tools">
            {[
              ['Demand', () => setShowDemandAdvisor(v => !v)],
              ['Rules', () => setShowRuleTagsDrawer(true)],
              ['History', () => setShowHistory(true)],
              ['Fairness Audit', () => setShowFairnessAudit(true)],
              ['Announcements & Audio', () => setShowAudio(v => !v)],
              ['Add Game', () => setShowAddGame(true)],
              ['Desk Settings', () => { initialCustomRef.current = custom; setShowSettings(true); }],
            ].map(([label, open]) => (
              <button type="button" key={label} onClick={() => { setShowMore(false); open(); }}>{label}</button>
            ))}
          </div>
        )}
        {/* Lazy-Loaded Smart Table-Starter Demand Advisor */}
        {showDemandAdvisor && venueId && (
          <div style={{ padding: '10px 16px', background: '#040D18', borderBottom: `1px solid ${c.borderColor}33` }}>
            <TableDemandAdvisorPanel
              venueId={venueId}
              compact
              onClose={() => setShowDemandAdvisor(false)}
            />
          </div>
        )}

        {/* ═══ LAZY-LOADED DESK POWER PANEL (PA VOICE, ETA PILLS, AI GAME-START RADAR) ═══ */}
        {showAudio && (
          <section className="wl-operations">
            <button className="wl-close" type="button" onClick={() => setShowAudio(false)}>Close Audio And Announcements</button>
            <DeskPowerPanel
              venueId={venueId}
              tables={tables}
              waitlists={waitlists}
              onOpenGamePrompt={(gt, st) => {
                setNewGameType(gt || '');
                setNewGameStakes(st || '');
                setNewGameTable('');
                setShowAddGame(true);
              }}
              onRefresh={() => fetchData()}
              onToast={setToast}
            />
            <DealerTicker accentColor={c.accentColor} bgColor={c.cardBgColor} borderColor={c.borderColor} fontSize={16} />
          </section>
        )}
        {breakTables.length > 0 && <div className="wl-breaks">Tables On Break · {breakTables.join(', ')}</div>}

        {/* ═══ LOAD ERROR BANNER ═══ */}
        {loadError && (
          <div style={{
            margin: '8px 16px 0', padding: '10px 14px', borderRadius: '8px',
            background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.4)',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#F87171', fontSize: '13px', fontWeight: 700 }}>
              <AlertTriangle size={15} />
              <span>{loadError}</span>
            </div>
            <button
              type="button"
              onClick={() => fetchData()}
              style={{
                padding: '6px 12px', borderRadius: '6px', background: '#0C55C0', color: '#FFFFFF',
                border: 'none', fontSize: '12px', fontWeight: 700, cursor: 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: '4px'
              }}
            >
              <RefreshCw size={12} /> Retry
            </button>
          </div>
        )}

        {/* ═══ SMS / ACTION STATUS BANNER (With Optional Undo For No-Show) ═══ */}
        {smsStatus && (
          <div style={{
            margin: '6px 16px 0', padding: '8px 12px', fontSize: '13px', fontWeight: 700,
            color: c.accentColor, background: '#0A1829', border: `1px solid ${c.borderColor}`,
            borderRadius: '6px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px'
          }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              {smsStatus.type === 'sent' ? <MessageSquare size={14} /> : <Phone size={14} />}
              {smsStatus.text}
            </span>
            {smsStatus.undoEntry && (
              <button
                type="button"
                onClick={() => handleUndoNoShow(smsStatus.undoEntry)}
                style={{
                  padding: '4px 10px', borderRadius: '5px', background: '#0C55C0', color: '#FFFFFF',
                  border: 'none', fontSize: '12px', fontWeight: 700, cursor: 'pointer'
                }}
              >
                Undo No-Show
              </button>
            )}
          </div>
        )}

        {/* ═══ BRAVO GRID (with overflowX: auto) ═══ */}
        {gameEntries.length === 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '40px 16px' }}>
            <Users size={40} color={`${c.textColor}33`} />
            <p style={{ color: `${c.textColor}88`, marginTop: '12px', fontSize: '16px', fontWeight: 600 }}>
              {loadError ? 'Game List Unavailable' : filtering ? 'No Players Match This Filter' : 'No Games Yet'}
            </p>
            {!loadError && !filtering && <button type="button" className="wl-close" onClick={() => setShowAddGame(true)}>Add Game</button>}
          </div>
        ) : (
          <div>
            <label className="wl-game-selector">Game
              <select aria-label="Game" value={mobileGame} onChange={e => setSelectedGame(e.target.value)}>
                {gameEntries.map(([label]) => <option key={label}>{label}</option>)}
              </select>
            </label>
            <div className="wl-games">
            {gameEntries.map(([gameLabel, entries]) => {
              const tableNums = getTableNums(gameLabel);
              const fullQueue = waitlistByGame[gameLabel];
              const waiting = fullQueue.filter(entry => entry.status === 'waiting');
              const waitMinutes = groupWaitMinutes(waiting);

              // Find must-move chain for this game using NORMALIZED stakes and multi-word safe parser
              const parsedCol = parseGameLabel(gameLabel);
              const colGameType = parsedCol.gameType.toLowerCase();
              const colStakesNorm = normStakes(parsedCol.stakes);
              const mmGroup = mmGroups.find(g =>
                (g.game_type || '').toLowerCase() === colGameType &&
                normStakes(g.stakes) === colStakesNorm
              );
              const chain = Array.isArray(mmGroup?.chain) ? mmGroup.chain : [];
              const mmTables = chain.filter((g, i) => i > 0 && g.is_must_move && Array.isArray(g.seats) && g.seats.length > 0);

              return (
                <section key={gameLabel} aria-label={gameLabel} className="wl-game" data-selected={gameLabel === mobileGame}>
                  <div className="wl-card" style={{ borderColor: c.borderColor }}>
                    <div className="wl-card-heading" style={{ background: headerGradient, borderBottom: headerBorderBottom }}>
                      <button type="button" className="wl-game-title" aria-label={`Edit ${gameLabel}`}
                        onClick={() => {
                          const parsed = parseGameLabel(gameLabel);
                          setEditGame({ oldLabel: gameLabel, gameType: parsed.gameType, stakes: parsed.stakes });
                        }}>{gameLabel}</button>
                      <span className="wl-count">{waiting.length} Waiting{waitMinutes > 0 ? ` · ~${waitMinutes} Min` : ''}</span>
                      <button type="button" className="wl-game-add" aria-label={`Add Player To ${gameLabel}`} onClick={() => openAddPlayer(gameLabel)}>
                        <Plus size={17} />
                      </button>
                    </div>

                    {/* Active Table Numbers Sub-Row */}
                    <div style={{ padding: '5px 8px', textAlign: 'center', fontSize: '13px', color: `${c.textColor}AA`, borderBottom: `1px solid ${c.borderColor}55`, background: c.cardBgColor, fontWeight: 700, letterSpacing: '0.5px' }}>
                      {tableNums.length > 0 ? tableNums.map((tn, i) => (
                        <span key={tn}>
                          {i > 0 && ' · '}
                          <span style={{ color: tableRoles.get(String(tn)) === 'Main' ? c.accentColor : c.textColor }}>
                            {[`T${tn}`, tableRoles.get(String(tn))].filter(Boolean).join(' ')}
                          </span>
                        </span>
                      )) : 'Interest List'}
                    </div>

                    {/* Player Rows */}
                    <div style={{ background: c.bgColor }}>
                      {entries.map((entry) => {
                        const entryIdx = fullQueue.indexOf(entry);
                        const isCalled = entry.status === 'called';
                        const isSelected = selectedPlayer?.id === entry.id;
                        const source = resolveEntrySource(entry);
                        const badgeMeta = getSourceBadgeMeta(source);
                        const isCheckedIn = !!entry.checked_in_at;
                        const isRemoteHold = (source === 'web' || source === 'call_in' || source === 'phone') && !isCheckedIn;
                        const displayNote = cleanDisplayNotes(entry.notes);

                        const delivery = entry.call_delivery;
                        return (
                          <div key={entry.id} id={`wl-entry-${entry.id}`}>
                            <div
                              style={{
                                padding: '8px 10px',
                                borderBottom: `1px solid ${c.bgColor === '#000000' ? '#132A42' : c.borderColor + '22'}`,
                                display: 'flex', alignItems: 'center',
                                justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap',
                                backgroundColor: isCalled
                                  ? `${c.accentColor}16`
                                  : isSelected ? 'rgba(134,218,255,0.08)'
                                      : 'transparent'
                              }}
                            >
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0, flex: '1 1 110px', overflowWrap: 'anywhere' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                  <span style={{
                                    fontSize: `${c.playerFontSize}px`, fontWeight: 700, letterSpacing: '0.2px',
                                    color: isCalled ? c.accentColor : c.textColor,
                                    lineHeight: 1.15
                                  }}>
                                    {isCalled ? 'Called · ' : `${entry.place_in_line ?? (waiting.indexOf(entry) + 1)}. `}{titleCase(entry.player_name)}
                                  </span>
                                  {isCheckedIn && <CheckCircle size={14} color="#10B981" title="Arrived" />}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                                  <span style={{
                                    fontSize: '10px', fontWeight: 800, padding: '1px 6px', borderRadius: '4px',
                                    background: badgeMeta.bg, border: `1px solid ${badgeMeta.border}`,
                                    color: badgeMeta.color, letterSpacing: '0.3px'
                                  }}>
                                    {badgeMeta.label}
                                  </span>
                                  {isRemoteHold && entry.hold_expires_at && (
                                    <time dateTime={entry.hold_expires_at}>Check In By {roomTime(entry.hold_expires_at)}</time>
                                  )}
                                  {(entry.call_count || 0) > 1 && (
                                    <span style={{
                                      fontSize: '10px', fontWeight: 800, padding: '1px 5px', borderRadius: '4px',
                                      background: '#132A42', color: '#86DAFF'
                                    }}>
                                      {entry.call_count}x
                                    </span>
                                  )}
                                  {displayNote && (
                                    <span style={{ fontSize: '11px', color: '#9FB3C8', maxWidth: '150px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={displayNote}>
                                      {displayNote}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="wl-row-actions">
                                <button className="wl-next" type="button" disabled={Boolean(actionLock || callLoading)}
                                  aria-label={`${isCalled ? 'Seat' : 'Call'} ${titleCase(entry.player_name)}`}
                                  onClick={() => isCalled ? setSeatModal(entry) : handleCall(entry)}>
                                  {isCalled ? 'Seat' : 'Call'}
                                </button>
                                <button type="button" aria-label={`More Actions For ${titleCase(entry.player_name)}`}
                                  aria-expanded={isSelected} onClick={() => setSelectedPlayer(isSelected ? null : entry)}>•••</button>
                              </div>
                              {isCalled && (
                                <div className="wl-call-receipt">
                                  {entry.last_called_at && <time dateTime={entry.last_called_at}>Called {roomTime(entry.last_called_at)}</time>}
                                  {entry.call_expires_at && <CallClock expiresAt={entry.call_expires_at} />}
                                  <span>{SMS_LABELS[delivery?.sms_status] || 'Text Status Unknown'}</span>
                                  {delivery?.retryable && delivery.notification_id && delivery.retry_key && (
                                    <button type="button" disabled={Boolean(actionLock)} onClick={() => retryText(entry)}>Retry Text</button>
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Expanded Action Bar (Lazy-Loaded) */}
                            {isSelected && (
                              <WaitlistSecondaryModals
                                section="playerActions"
                                entry={entry}
                                entries={fullQueue}
                                entryIdx={entryIdx}
                                isCheckedIn={isCheckedIn}
                                isCalled={isCalled}
                                custom={c}
                                actionLock={actionLock}
                                callLoading={callLoading}
                                canMoveUp={!isCalled && entryIdx > 0 && sameSortTier(entry, fullQueue[entryIdx - 1])}
                                canMoveDown={!isCalled && entryIdx < fullQueue.length - 1 && sameSortTier(entry, fullQueue[entryIdx + 1])}
                                onCheckIn={handleCheckIn}
                                onCall={handleCall}
                                onHoldExtend={handleHoldExtend}
                                onSeat={setSeatModal}
                                onPass={handlePass}
                                onAnnouncePa={(targetEntry, displayName) => {
                                  triggerAnnounceSeatReady({
                                    playerName: targetEntry.player_name,
                                    gameLabel: `${String(targetEntry.game_type || '').toUpperCase()} ${targetEntry.stakes || ''}`.trim(),
                                    stakes: targetEntry.stakes,
                                    force: true,
                                  }).then((spoken) => {
                                    showBanner(
                                      'sent',
                                      spoken
                                        ? `PA Announced For ${displayName}`
                                        : `PA Chime Played For ${displayName}`
                                    );
                                  });
                                }}
                                onReorder={handleReorder}
                                onNoShow={handleNoShow}
                                onRemove={handleRemove}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>

                  </div>

                  {/* ═══ MUST-MOVE SIDE COLUMNS ═══ */}
                  {mmTables.map(mmGame => {
                    const seats = Array.isArray(mmGame.seats) ? mmGame.seats : [];
                    const targetGame = chain.find(g => String(g.id) === String(mmGame.move_target_game_id)) || chain[0];
                    const targetOpenSeats = Array.isArray(targetGame?.open_seats)
                      ? targetGame.open_seats.length
                      : (targetGame ? Math.max(0, (targetGame.max_seats || 9) - (targetGame.player_count || 0)) : 0);
                    const canMove = targetOpenSeats > 0 && seats.length > 0 && targetGame;
                    const nextPlayer = seats[0] || null;
                    const mmTimeAgo = (dateStr) => {
                      if (!dateStr || !nowMs) return '';
                      const mins = Math.max(0, Math.floor((nowMs - new Date(dateStr).getTime()) / 60000));
                      return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
                    };

                    return (
                      <div
                        key={`mm-${mmGame.id}`}
                        style={{
                          minWidth: 0,
                          border: `3px solid ${c.accentColor}44`,
                          borderRadius: '6px', display: 'flex', flexDirection: 'column',
                          overflow: 'hidden', background: c.bgColor
                        }}
                      >
                        <div style={{
                          padding: '10px 8px', textAlign: 'center',
                          background: `linear-gradient(180deg, ${c.accentColor}25, ${c.accentColor}10)`,
                          borderBottom: `2px solid ${c.accentColor}33`
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px', marginBottom: '2px' }}>
                            <ArrowRightLeft size={14} color={c.accentColor} />
                            <span style={{ fontSize: '12px', fontWeight: 800, color: c.accentColor, letterSpacing: '0.5px', textTransform: 'uppercase' }}>
                              Must-Move List
                            </span>
                          </div>
                          <div style={{ fontSize: '11px', color: `${c.textColor}88`, fontWeight: 700 }}>
                            T{mmGame.table_number} → T{targetGame?.table_number ?? '?'}
                          </div>
                        </div>

                        <div style={{ flex: 1, overflow: 'auto' }}>
                          {seats.map((seat, idx) => {
                            const isNext = idx === 0;
                            return (
                              <div
                                key={seat.id}
                                style={{
                                  padding: '6px 8px', display: 'flex', alignItems: 'center', gap: '6px',
                                  borderBottom: `1px solid ${c.bgColor === '#000000' ? '#132A42' : c.borderColor + '22'}`,
                                  background: isNext ? `${c.accentColor}14` : 'transparent'
                                }}
                              >
                                <span style={{
                                  width: '20px', height: '20px', borderRadius: '4px', flexShrink: 0,
                                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                                  fontSize: '10px', fontWeight: 800,
                                  background: isNext ? c.accentColor : '#132A42',
                                  color: isNext ? '#040D18' : '#BDD0E2'
                                }}>
                                  {idx + 1}
                                </span>
                                <span style={{ flex: 1, minWidth: 0 }}>
                                  <span style={{
                                    fontSize: `${Math.max(13, c.playerFontSize - 10)}px`,
                                    fontWeight: isNext ? 700 : 500,
                                    color: isNext ? c.accentColor : `${c.textColor}AA`,
                                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block'
                                  }}>
                                    {titleCase(seat.player_name || 'Unknown')}
                                  </span>
                                  {seat.seated_at && (
                                    <span style={{ fontSize: '10px', color: '#9FB3C8' }}>
                                      {mmTimeAgo(seat.seated_at)}
                                    </span>
                                  )}
                                </span>
                                {isNext && (
                                  <span style={{
                                    padding: '2px 5px', borderRadius: '3px', fontSize: '9px', fontWeight: 800,
                                    letterSpacing: '0.4px', flexShrink: 0,
                                    background: canMove ? c.accentColor : '#EF4444',
                                    color: canMove ? '#040D18' : '#FFFFFF'
                                  }}>
                                    {canMove ? 'Next' : 'Full'}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        {canMove && nextPlayer && (
                          <div style={{ padding: '6px 8px', borderTop: `1px solid ${c.accentColor}22` }}>
                            <button
                              type="button"
                              disabled={moveLoading === mmGame.id}
                              onClick={() => handleMoveMustMove(mmGame, targetGame)}
                              style={{
                                width: '100%', padding: '8px 6px', fontSize: '11px', fontWeight: 800,
                                letterSpacing: '0.3px', textTransform: 'uppercase',
                                background: `linear-gradient(180deg, ${lighten(c.headerColor, 10)}, ${darken(c.headerColor, 10)})`,
                                border: `1px solid ${c.accentColor}`, borderRadius: '4px',
                                color: '#FFFFFF', cursor: 'pointer',
                                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
                                opacity: moveLoading === mmGame.id ? 0.6 : 1
                              }}
                            >
                              {moveLoading === mmGame.id ? <Loader2 size={12} className="animate-spin" /> : <ArrowRight size={12} />}
                              Move → T{targetGame?.table_number}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </section>
              );
            })}
            </div>
          </div>
        )}

        <div className="wl-dialogs">
        {/* ═══ SEAT MODAL - Club Arena Oval Poker Table Visual (Dynamic 2..10-Max Seats) ═══ */}
        {seatModal && (() => {
          const seatGameType = (seatModal.game_type || '').toUpperCase();
          const seatStakesRaw = (seatModal.stakes || '').trim();
          const seatStakesNorm = normStakes(seatStakesRaw);

          // Only show tables that have an active cash game so seating never triggers 400 NO_MATCHING_GAME
          const playableTables = activeTables.filter(t => {
            const games = Array.isArray(t.commander_games) ? t.commander_games : [];
            const hasActiveGame = Boolean(t.current_game_id || games.some(g => g && g.status !== 'closed'));
            return hasActiveGame && t.mode !== 'tournament' && t.table_purpose !== 'tournament' && !t.tournament_id;
          });

          const matchingTables = playableTables.filter(t => {
            const games = Array.isArray(t.commander_games) ? t.commander_games : [];
            const activeGame = games.find(g => g && g.status !== 'closed') || games[0];
            const tGame = (t.game_type || t.current_game_type || activeGame?.game_type || '').toUpperCase();
            const tStakes = normStakes(t.stakes || t.current_stakes || activeGame?.stakes || '');
            return tGame === seatGameType && tStakes === seatStakesNorm;
          });
          const tablesToShow = matchingTables.length > 0 ? matchingTables : playableTables;
          const tablesWithOpen = tablesToShow.filter(t => {
            const seated = Array.isArray(t.seats) ? t.seats.filter(s => s.status === 'occupied').length : 0;
            return seated < (t.max_seats || 9);
          });

          return (
            <div style={overlayStyle} onClick={() => setSeatModal(null)}>
              <div style={{ ...modalStyle(c), maxWidth: '700px', padding: '20px' }} onClick={e => e.stopPropagation()}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                  <div>
                    <h3 style={{ fontSize: '18px', fontWeight: 700, color: c.accentColor, margin: 0 }}>Seat Player</h3><p className="normal-case">{club.name}</p>
                    <p style={{ fontSize: '14px', color: `${c.textColor}99`, margin: '2px 0 0' }}>
                      {titleCase(seatModal.player_name)} - {seatStakesRaw} {seatGameType}
                    </p>
                  </div>
                  <button type="button" onClick={() => setSeatModal(null)} aria-label="Close Seat Modal" style={modalCloseStyle(c)}><X size={14} /></button>
                </div>
                <div style={{ maxHeight: '70vh', overflowY: 'auto' }}>
                  {tablesWithOpen.length === 0 ? (
                    <p style={{ color: `${c.textColor}88`, textAlign: 'center', padding: '24px', fontSize: '14px' }}>
                      No Active Tables With Open Seats For {seatStakesRaw} {seatGameType}
                    </p>
                  ) : tablesWithOpen.map((table) => {
                    const maxSeats = table.max_seats || 9;
                    const seats = Array.isArray(table.seats) ? table.seats : [];
                    const tableRole = tableRoles.get(String(table.table_number));
                    const games = Array.isArray(table.commander_games) ? table.commander_games : [];
                    const activeGame = games.find(g => g && g.status !== 'closed') || games[0];
                    const tGame = (table.game_type || table.current_game_type || activeGame?.game_type || '').toUpperCase();
                    const tStakes = (table.stakes || table.current_stakes || activeGame?.stakes || '').trim();
                    const occupiedCount = seats.filter(s => s.status === 'occupied').length;
                    const openCount = maxSeats - occupiedCount;
                    const seatArr = Array.from({ length: maxSeats }, (_, i) => {
                      const taken = seats.find(s => Number(s.seat_number) === i + 1 && s.status === 'occupied');
                      return { number: i + 1, taken };
                    });
                    const { dealerPos, seatPositions } = computeTableSeatPositions(seatArr.length);

                    return (
                      <div key={table.id || table.table_number} role="group" aria-label={`Table ${table.table_number}`} style={{ background: '#0A1829', borderRadius: '12px', border: `1px solid ${c.borderColor}`, marginBottom: '12px', overflow: 'hidden' }}>
                        <div style={{ padding: '10px 16px', background: 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)', color: '#FFFFFF', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div>
                            <div style={{ fontSize: '15px', fontWeight: 800 }}>Table {table.table_number}</div>
                            <div style={{ fontSize: '12px', opacity: 0.92 }}>{tGame} · {tStakes} · {maxSeats}-Max</div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            {tableRole && <span style={{ padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700, background: 'rgba(255,255,255,0.25)', marginRight: 6 }}>{tableRole}</span>}
                            <div style={{ fontSize: 11, marginTop: 4, opacity: 0.9 }}>
                              {occupiedCount}/{maxSeats} Seated
                              {openCount > 0 && <span style={{ color: '#86efac', marginLeft: 4 }}>({openCount} Open)</span>}
                            </div>
                          </div>
                        </div>

                        <div style={clubArenaRoomStyle({ position: 'relative', width: '100%', paddingBottom: '60%', overflow: 'hidden' })}>
                          <div className={SEAT_BOX_CLASS} style={{ ...SEAT_BOX_STYLE, position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: '1 / 1', marginTop: '-20%' }}>
                            <ClubArenaTableFelt />

                            <div className="ca-seat-center" style={{ position: 'absolute', top: '48%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 5, textAlign: 'center' }}>
                              <div style={{ fontSize: sp(12, 9), fontWeight: 600, color: 'rgba(255,255,255,0.5)', textTransform: 'uppercase', letterSpacing: 1.5, marginBottom: 4 }}>
                                Table {table.table_number}
                              </div>
                              <div style={{ fontSize: sp(18, 12), fontWeight: 800, color: 'rgba(255,255,255,0.9)', textTransform: 'uppercase', letterSpacing: 1 }}>
                                {tStakes} {tGame}
                              </div>
                              <div style={{ fontSize: sp(12, 9), color: '#4ADE80', marginTop: 6, fontWeight: 700 }}>
                                Tap An Open Seat To Assign
                              </div>
                            </div>

                            <div className={seatClass(50, 'ca-seat--dealer')} style={{ position: 'absolute', top: dealerPos.top, left: dealerPos.left, transform: 'translate(-50%, -50%)', textAlign: 'center', width: sp(70, 30), zIndex: 3, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                              <div className="ca-seat__avatar" style={clubArenaDealerPuckStyle(sp(44, 20), { margin: '0 auto 2px' })}>D</div>
                            </div>

                            {seatArr.map((seat, idx) => {
                              const pos = seatPositions[idx];
                              const isOccupied = !!seat.taken;
                              const firstName = seat.taken?.player_name?.split(' ')[0] || '';
                              const initial = firstName ? firstName[0].toUpperCase() : '';
                              const leftPct = parseFloat(pos.left);
                              const isLeftSide = leftPct < 25;
                              const isRightSide = leftPct > 75;
                              const badgeTransform = isLeftSide
                                ? `translate(calc(-1 * ${sp(14)}), -50%)`
                                : isRightSide
                                  ? `translate(calc(-100% + ${sp(14)}), -50%)`
                                  : 'translate(-50%, -50%)';
                              const badgeDirection = isRightSide ? 'row-reverse' : 'row';

                              if (isOccupied) {
                                return (
                                  <div key={seat.number} className={seatClass(leftPct)} style={{
                                    position: 'absolute', top: pos.top, left: pos.left,
                                    transform: badgeTransform, zIndex: 2,
                                    display: 'flex', flexDirection: badgeDirection, alignItems: 'center', gap: sp(6, 2),
                                    background: 'rgba(10,24,41,0.92)', borderRadius: sp(12, 6),
                                    padding: `${sp(4, 2)} ${sp(10, 4)} ${sp(4, 2)} ${sp(4, 2)}`,
                                    border: '2px solid rgba(25,129,236,0.55)',
                                    backdropFilter: 'blur(6px)', minWidth: sp(60, 30)
                                  }}>
                                    <div className="ca-seat__avatar" style={{
                                      width: sp(44, 20), height: sp(44, 20), borderRadius: '50%', flexShrink: 0,
                                      background: 'linear-gradient(135deg, #1981EC, #0C55C0)',
                                      border: '2px solid rgba(25,129,236,0.6)',
                                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                                      fontSize: sp(18, 9), fontWeight: 800, color: '#FFFFFF'
                                    }}>{initial}</div>
                                    <div className="ca-seat__name" style={{ fontSize: sp(11, 9), fontWeight: 600, color: '#F2F7FF', maxWidth: sp(70, 30), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {firstName}
                                    </div>
                                  </div>
                                );
                              }

                              return (
                                <button
                                  key={seat.number}
                                  type="button"
                                  className={seatClass(leftPct)}
                                  disabled={actionLock === seatModal.id}
                                  onClick={() => handleSeat(seatModal, table, seat.number)}
                                  style={{
                                    position: 'absolute', top: pos.top, left: pos.left,
                                    transform: badgeTransform, zIndex: 2,
                                    display: 'flex', flexDirection: badgeDirection, alignItems: 'center', gap: sp(6, 2),
                                    background: 'rgba(10,24,41,0.8)', borderRadius: sp(12, 6),
                                    padding: `${sp(4, 2)} ${sp(10, 4)} ${sp(4, 2)} ${sp(4, 2)}`,
                                    border: '2px solid rgba(74,222,128,0.55)',
                                    backdropFilter: 'blur(6px)', minWidth: sp(60, 30),
                                    cursor: 'pointer', transition: 'all 0.2s'
                                  }}
                                >
                                  <div className="ca-seat__avatar" style={{
                                    width: sp(44, 20), height: sp(44, 20), borderRadius: '50%', flexShrink: 0,
                                    background: 'rgba(74,222,128,0.18)',
                                    border: '2px solid rgba(74,222,128,0.5)',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    fontSize: sp(16, 8), fontWeight: 800, color: '#4ADE80'
                                  }}>{seat.number}</div>
                                  <div className="ca-seat__name" style={{ fontSize: sp(10, 8), fontWeight: 700, color: '#4ADE80', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                                    Open
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })()}

        {/* ═══ LAZY-LOADED MULTI-GAME ADD PLAYER MODAL ═══ */}
        {showAddWalkIn && (
          <AddPlayerModal
            onSubmit={handleAddWalkIn}
            entries={activeWaitlist}
            holdMinutes={holdMinutes}
            onOpenEntry={(entry) => {
              setShowAddWalkIn(false);
              setSearchQuery('');
              setSourceFilter('all');
              const label = canonicalLabelByNormKey[`${String(entry.game_type || '').toUpperCase()}|${normStakes(entry.stakes)}`];
              if (label) setSelectedGame(label);
              setSelectedPlayer(entry);
              requestAnimationFrame(() => document.getElementById(`wl-entry-${entry.id}`)?.scrollIntoView({ block: 'center' }));
            }}
            onClose={() => setShowAddWalkIn(false)}
            activeTables={activeTables}
            venueGameTypes={venueGameTypes}
            custom={custom}
            defaultGame={addGameType}
            defaultSource={addDefaultSource}
          />
        )}

        {/* ═══ LAZY-LOADED WAITLIST FAIRNESS & ANTI-BUMP AUDIT DRAWER ═══ */}
        {showRuleTagsDrawer && (
          <TableRuleTagsDrawer
            open={showRuleTagsDrawer}
            onClose={() => setShowRuleTagsDrawer(false)}
            venueId={venueId}
          />
        )}
        {showFairnessAudit && (
          <WaitlistFairnessDrawer
            isOpen={showFairnessAudit}
            onClose={() => setShowFairnessAudit(false)}
          />
        )}
        {showHistory && (
          <WaitlistHistoryDrawer
            isOpen={showHistory}
            onClose={() => setShowHistory(false)}
            venueId={venueId}
            onRestored={(row) => {
              setToast({ type: 'success', text: `${titleCase(row.player_name || 'Player')} Restored To Waitlist` });
              fetchData();
              broadcastChange('waitlist');
            }}
          />
        )}

        {/* ═══ LAZY-LOADED TABLE CHANGE QUEUE DRAWER ═══ */}
        <div hidden={!showTableChanges}>
          <TableChangeDrawer
            entries={tableChangeEntries}
            nowMs={nowMs}
            custom={custom}
            actionLock={actionLock}
            onClose={() => setShowTableChanges(false)}
            onAddNew={() => {
              setShowTableChanges(false);
              openAddPlayer('', 'table_change');
            }}
            onCall={handleCall}
            onSeat={(entry) => { setShowTableChanges(false); setSeatModal(entry); }}
            onRemove={handleRemove}
            onReorder={(entry, dir) => handleReorder(entry, dir, tableChangeEntries)}
          >
            <TableChangeBoardPanel venueId={venueId} tables={tables} nowMs={nowMs}
              onCountChange={setPreferenceCount} onToast={setToast} onRefresh={() => fetchData()} />
          </TableChangeDrawer>
        </div>

        {/* ═══ LAZY-LOADED SECONDARY MODALS (Edit Game, Add Game, Desk Customization) ═══ */}
        {(editGame || showAddGame || showSettings) && (
          <WaitlistSecondaryModals
            custom={custom}
            defaultCustom={DEFAULT_CUSTOM}
            editGame={editGame}
            setEditGame={setEditGame}
            onRenameGame={handleRenameGame}
            onRemoveGame={handleRemoveGame}
            onCloseEditGame={() => setEditGame(null)}
            showAddGame={showAddGame}
            newGameType={newGameType}
            setNewGameType={setNewGameType}
            newGameStakes={newGameStakes}
            setNewGameStakes={setNewGameStakes}
            newGameTable={newGameTable}
            setNewGameTable={setNewGameTable}
            onAddGame={handleAddGame}
            onCloseAddGame={() => setShowAddGame(false)}
            showSettings={showSettings}
            onSaveSettings={(newCustom) => { initialCustomRef.current = null; saveCustomization(newCustom); setShowSettings(false); }}
            onCloseSettings={() => { initialCustomRef.current = null; setShowSettings(false); }}
            onUpdateCustom={setCustom}
            onUploadLogo={handleUploadDeskLogo}
            renderColorPicker={(label, value, onChange) => (
              <SdSwatchPicker label={label} value={value} onChange={onChange} />
            )}
          />
        )}
        </div>
      </div>

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#31A24C' : '#EF4444',
          color: '#FFFFFF', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.45)',
          display: 'flex', alignItems: 'center', gap: 8, maxWidth: 380
        }}>
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss Toast" style={{
            background: 'none', border: 'none', color: '#FFFFFF',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8
          }}>×</button>
        </div>
      )}

      {/* P0-9: Mounted ConfirmDialog */}
      <ConfirmDialog />

      <InlineStyle css={`
        .wl-desk { min-width:0; }
        .wl-dialogs { position:relative; z-index:1101; }
        .wl-summary,.wl-count { font-size:14px; font-weight:700; color:#d7e6f3; }
        .wl-toolbar,.wl-tools,.wl-game-selector,.wl-row-actions,.wl-card-heading { display:flex; align-items:center; gap:8px; }
        .wl-toolbar,.wl-tools { padding:10px 16px; background:#091827; flex-wrap:wrap; }
        .wl-tools { border-top:1px solid #324a61; }
        .wl-toolbar button,.wl-tools button,.wl-toolbar select,.wl-game-selector select,.wl-row-actions button,.wl-game-add,.wl-close {
          display:inline-flex; align-items:center; justify-content:center; gap:6px; min-height:40px; padding:7px 12px;
          color:#eaf6ff; background:#11283e; border:1px solid #49657c; border-radius:6px; font:inherit; font-size:14px; font-weight:650; cursor:pointer;
        }
        .wl-toolbar .wl-primary,.wl-row-actions .wl-next { background:#1054ae; border-color:#72b9f4; color:white; }
        .wl-desk button:disabled { opacity:.6; }
        .wl-desk :focus-visible { outline:2px solid #a6e3ff; outline-offset:2px; }
        .wl-search { display:flex; align-items:center; gap:8px; flex:1 1 180px; max-width:440px; min-width:0; padding:0 12px; background:#101f30; border:1px solid #49657c; border-radius:6px; color:#b5d6ef; }
        .wl-search input { min-width:0; width:100%; min-height:38px; color:#edf7ff; background:transparent; border:0; font:inherit; font-size:14px; }
        .wl-games { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); align-items:start; gap:12px; padding:12px 16px; }
        .wl-card { border:1px solid; border-radius:8px; overflow:hidden; }
        .wl-game { min-width:0; display:grid; gap:6px; }
        .wl-card-heading { padding:8px 10px; flex-wrap:wrap; }
        .wl-game-title { margin-right:auto; padding:0; border:0; background:transparent; color:white; font:inherit; font-size:clamp(18px,2vw,24px); font-weight:800; cursor:pointer; }
        .wl-count { color:white; }
        .wl-call-receipt { display:flex; align-items:center; gap:6px 12px; flex-wrap:wrap; width:100%; font-size:12px; color:#c5dcef; }
        .wl-call-receipt button { cursor:pointer; color:#eaf6ff; padding:4px 9px; background:#11283e; border:1px solid #49657c; border-radius:5px; }
        .wl-sync { font-size:12px; color:#b8cfe1; }
        .wl-signup-result { display:grid; gap:8px; margin-top:14px; border-top:1px solid #49657c; padding-top:12px; }
        .wl-signup-result button,.wl-signup-submit { border:1px solid #6e93b8; color:#f1f7ff; background:#173451; padding:9px 12px; border-radius:6px; cursor:pointer; }
        .wl-signup-submit { width:100%; display:flex; align-items:center; justify-content:center; gap:8px; margin-top:14px; font-weight:700; min-height:44px; background:#1054ae; }
        .wl-game-add { min-width:38px; padding:5px; background:#113859; }
        .wl-row-actions { gap:4px; }
        .wl-row-actions button { min-height:36px; padding:5px 9px; }
        .wl-game-selector { display:none; }
        .wl-close,.wl-breaks { margin:8px 16px; }
        @media(max-width:1050px) { .wl-games { grid-template-columns:repeat(2,minmax(0,1fr)); } }
        @media(max-width:700px) {
          .wl-games { grid-template-columns:minmax(0,1fr); padding:8px; }
          .wl-game[data-selected="false"] { display:none; }
          .wl-game-selector { display:flex; margin:8px 8px 0; }
          .wl-game-selector select { flex:1; }
          .wl-toolbar,.wl-tools { padding:8px; }
        }
      `} />
    </>
  );
}

const overlayStyle = {
  position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(4,13,24,0.85)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
};

function modalStyle(c) {
  return {
    background: '#0A1829', border: `1px solid ${c.borderColor}`, borderRadius: '10px',
    width: '100%', maxWidth: '420px', padding: '20px'
  };
}

function modalCloseStyle(c) {
  return {
    width: '30px', height: '30px', borderRadius: '6px', background: '#132A42',
    border: `1px solid ${c.borderColor}`, display: 'flex', alignItems: 'center',
    justifyContent: 'center', cursor: 'pointer', color: '#BDD0E2'
  };
}
