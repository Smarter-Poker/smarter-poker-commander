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
import Pagination from '../../../src/components/commander/shared/Pagination';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import {
  Loader2, Users, UserPlus, ArrowLeft, ArrowRight, ArrowRightLeft,
  PhoneCall, Armchair, SkipForward, Trash2, MessageSquare, Phone,
  X, Settings, Upload, Plus, Trash, GripVertical, CheckCircle,
  Search, ArrowUp, ArrowDown, Clock, Pause, Play, AlertTriangle, RefreshCw, UserX, Volume2
} from 'lucide-react';
import dynamic from 'next/dynamic';
import DealerTicker from '../../../src/components/commander/shared/DealerTicker';
import { getVenueId, getStaffData, getStaffSession } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../../src/components/commander/shared/ConfirmModal';
import { titleCase } from '../../../src/lib/commander/formatters';
import { lighten, darken } from '../../../src/lib/commander/colorUtils';
import { normalizeSdColors, DESK_COLOR_KEYS } from '../../../src/lib/commander/sdPalette';
import SdSwatchPicker from '../../../src/components/commander/shared/SdSwatchPicker';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import ClubArenaTableFelt, {
  clubArenaRoomStyle, clubArenaDealerPuckStyle, seatScale, seatClass,
  SEAT_BOX_CLASS, SEAT_BOX_STYLE
} from '../../../src/components/commander/shared/ClubArenaTable';
import { apiData } from '../../../src/lib/commander/apiShape';
import { playSeatCall } from '../../../src/lib/commander/soundEngine';
import { announceSeatReady } from '../../../src/lib/commander/paAnnouncer';

const SkeletonDark = dynamic(() => import('../../../src/components/ui/SkeletonDark'), { ssr: false });
const AddPlayerModal = dynamic(() => import('../../../src/components/commander/waitlist/AddPlayerModal'), { ssr: false });
const TableChangeDrawer = dynamic(() => import('../../../src/components/commander/waitlist/TableChangeDrawer'), { ssr: false });
const DeskPowerPanel = dynamic(() => import('../../../src/components/commander/waitlist/DeskPowerPanel'), { ssr: false });

// Seat Player badges scale with the seat box; ~658px is its width in the 700px modal on desktop.
const sp = seatScale(658);

const GAMES_PER_PAGE = 4;
const ROTATE_INTERVAL = 10000;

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
  { id: 'all', label: 'All' },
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
  if (raw === 'staff' || raw === 'kiosk') return 'walk_in';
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
    default:
      return { label: 'Walk-In', bg: 'rgba(68,94,119,0.25)', border: '#445E77', color: '#BDD0E2' };
  }
}

function cleanDisplayNotes(notes) {
  if (!notes || typeof notes !== 'string') return '';
  return notes.replace(/\[SOURCE:[^\]]+\]/gi, '').trim();
}

function formatCountdownMMSS(remainingMs) {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export default function WaitlistDesk() {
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
  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [currentPage, setCurrentPage] = useState(0);
  const [rotatePaused, setRotatePaused] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [custom, setCustom] = useState(DEFAULT_CUSTOM);
  const [callTimeoutMinutes, setCallTimeoutMinutes] = useState(10);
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
  const preSettingsCustomRef = useRef(null);
  const waitlistsRef = useRef([]);
  const handleCallRef = useRef(null);

  // Hydration-safe 1-second live clock for Call-In & Hold countdowns
  const [nowMs, setNowMs] = useState(null);
  useEffect(() => {
    setNowMs(Date.now());
    const iv = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);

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
          const timeoutVal = Number(settingsPayload.call_timeout_minutes);
          if (json.success && timeoutVal > 0) {
            setCallTimeoutMinutes(timeoutVal);
          }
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

  const callTimeoutRef = useRef(callTimeoutMinutes);
  useEffect(() => { callTimeoutRef.current = callTimeoutMinutes; }, [callTimeoutMinutes]);

  const fetchData = useCallback(async (signal) => {
    try {
      const staffData = getStaffData();
      const vid = staffData?.venue_id || '';
      if (!vid) {
        setLoading(false);
        return;
      }
      const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
      const [tabRes, wlRes, mmRes] = await Promise.all([
        commanderFetch(`/api/commander/tables?venue_id=${vid}`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/waitlist?venue_id=${vid}`, fetchOpts).catch(() => null),
        commanderFetch(`/api/commander/games/must-move-status?venue_id=${vid}`, fetchOpts).catch(() => null)
      ]);

      const tabJson = tabRes ? await tabRes.json().catch(() => ({})) : { success: false };
      const wlJson = wlRes ? await wlRes.json().catch(() => ({})) : { success: false };
      const mmJson = mmRes ? await mmRes.json().catch(() => ({})) : { success: false };

      if ((!tabRes || !tabRes.ok || !tabJson.success) && (!wlRes || !wlRes.ok || !wlJson.success)) {
        setLoadError(extractApiError(wlJson, extractApiError(tabJson, 'Failed To Load Waitlist Board')));
      } else {
        setLoadError(null);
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
        const timeoutMs = Math.max(1, callTimeoutRef.current || 10) * 60 * 1000;
        const now = Date.now();
        // P0-8: Non-destructive auto-mark as no_show instead of hard-DELETE
        const expiredCalled = entries.filter(e =>
          e && e.status === 'called' && e.last_called_at &&
          (now - new Date(e.last_called_at).getTime()) > timeoutMs
        );
        if (expiredCalled.length > 0) {
          await Promise.all(expiredCalled.map(e =>
            commanderFetch(`/api/commander/waitlist/${e.id}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ status: 'no_show' })
            }).catch(err => { console.warn('[App] Non-critical no-show update:', err?.message || err); })
          ));
          const expiredIds = new Set(expiredCalled.map(e => e.id));
          setWaitlists(entries.filter(e => !expiredIds.has(e.id)));
        } else {
          setWaitlists(entries);
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Network Error Loading Waitlist Desk');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchData(controller.signal);
    const interval = setInterval(() => fetchData(controller.signal), 30000);
    return () => { controller.abort(); clearInterval(interval); };
  }, [fetchData]);

  const [venueId] = useState(() => getVenueId());
  useCommanderSync(venueId, () => fetchData(), { entities: ['waitlist', 'tables', 'games'] });

  // Keyboard shortcuts: '/' Focus Search, 'Escape' Close Modals (reverting live settings preview)
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (e.key === 'Escape') {
        setSeatModal(null);
        setShowAddWalkIn(false);
        setShowAddGame(false);
        setEditGame(null);
        if (preSettingsCustomRef.current) {
          setCustom(preSettingsCustomRef.current);
          preSettingsCustomRef.current = null;
        }
        setShowSettings(false);
        setShowTableChanges(false);
        setSelectedPlayer(null);
        return;
      }
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (String(e.key || '').toLowerCase() === 'n') {
        e.preventDefault();
        setShowAddWalkIn(true);
      } else if (String(e.key || '').toLowerCase() === 'c') {
        const nextWaiting = waitlistsRef.current?.find((w) => w && w.status === 'waiting');
        if (nextWaiting && handleCallRef.current) {
          e.preventDefault();
          handleCallRef.current(nextWaiting);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ── ACTION HANDLERS (All parse JSON BEFORE checking !res.ok) ─────
  const handleCall = async (entry) => {
    if (actionLock) return;
    if (!entry.player_phone) {
      setToast({
        type: 'error',
        text: `${titleCase(entry.player_name || 'Player')} Has No Phone On File — Page Verbally`
      });
    }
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
      const isRecall = !!callPayload.is_recall;
      setWaitlists(prev => prev.map(e => e.id === entry.id
        ? { ...e, status: 'called', call_count: nextCount, last_called_at: new Date().toISOString() }
        : e));
      const notifCount = callPayload.notifications_sent || 0;
      if (notifCount > 0) {
        showBanner('sent', `${titleCase(entry.player_name)} ${isRecall ? 'Re-Called' : 'Called'} (${nextCount}x)`);
      } else if (!entry.player_phone) {
        showBanner('none', `${titleCase(entry.player_name)} Marked Called — Verbal Page Only`);
      } else {
        showBanner('sent', `${titleCase(entry.player_name)} Marked Called (${nextCount}x)`);
      }
      playSeatCall();
      announceSeatReady(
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
      showBanner('none', 'Network Error Calling Player');
    } finally {
      setCallLoading(null);
      setActionLock(null);
    }
  };
  waitlistsRef.current = waitlists;
  handleCallRef.current = handleCall;

  const handleHoldExtend = async (entry, extraMinutes = 5) => {
    if (actionLock) return;
    setActionLock(entry.id);
    try {
      // Shift last_called_at forward by exact extraMinutes without ever writing a future timestamp
      const now = Date.now();
      const timeoutMs = Math.max(1, callTimeoutMinutes || 10) * 60 * 1000;
      const currentCalledMs = entry.last_called_at ? new Date(entry.last_called_at).getTime() : now;
      const effectiveBaseMs = Number.isFinite(currentCalledMs)
        ? Math.max(currentCalledMs, now - timeoutMs)
        : (now - timeoutMs);
      const shiftedIso = new Date(Math.min(now, effectiveBaseMs + extraMinutes * 60 * 1000)).toISOString();
      const res = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ last_called_at: shiftedIso })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', extractApiError(json, 'Failed To Extend Hold'));
        return;
      }
      setWaitlists(prev => prev.map(e => e.id === entry.id ? { ...e, last_called_at: shiftedIso } : e));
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

  const handleSeat = async (entry, tableObj, seatNumber) => {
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
          clear_other_lists: true
        })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', `Seat Failed: ${extractApiError(json, `Request Failed (${res.status})`)}`);
        await fetchData();
        return;
      }
      const seatPayload = apiData(json);
      const clearedOtherCount = Number(seatPayload.cleared_other_count) || 0;
      setWaitlists(prev => prev.filter(e => e.id !== entry.id));
      setSeatModal(null);
      setSelectedPlayer(null);
      busEmit.waitlistPlayerSeated(entry.player_name, tableNumber, seatNumber);
      busEmit.celebration('confetti');
      const clearedSuffix = clearedOtherCount > 0
        ? ` · Cleared ${clearedOtherCount} Other List${clearedOtherCount === 1 ? '' : 's'}`
        : '';
      showBanner('sent', `${titleCase(entry.player_name)} Seated At Table ${tableNumber} Seat ${seatNumber}${clearedSuffix}`);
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

  const submitAddWalkIn = async (playerData, gamesToJoin) => {
    try {
      const staffData = getStaffData();
      const results = await Promise.all(gamesToJoin.map(async (label) => {
        const parsed = parseGameLabel(label || 'NLH $1/$3');
        const gameType = parsed.gameType || 'NLH';
        const stakes = parsed.stakes || '$1/$3';
        const res = await commanderFetch('/api/commander/waitlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-idempotency-key': genIdempotencyKey() },
          body: JSON.stringify({
            venue_id: staffData?.venue_id,
            player_name: playerData.player_name,
            game_type: gameType,
            stakes,
            player_phone: playerData.phone || null,
            signup_method: playerData.signup_method || 'walk_in',
            notes: playerData.notes || null
          })
        });
        const json = await res.json().catch(() => ({}));
        return { ok: res.ok && json.success, label, error: extractApiError(json, `Failed (${res.status})`) };
      }));

      const added = results.filter(r => r.ok);
      const failed = results.filter(r => !r.ok);

      if (added.length > 0) {
        setShowAddWalkIn(false);
        busEmit.waitlistPlayerAdded(playerData.player_name, added.map(a => a.label).join(', '));
        const suffix = failed.length > 0 ? ` (${failed.length} Failed)` : '';
        showBanner('sent', `${titleCase(playerData.player_name)} Added To ${added.length} List${added.length > 1 ? 's' : ''}${suffix}`);
        await fetchData();
        broadcastChange('waitlist');
      } else {
        showBanner('none', failed[0]?.error || 'Failed To Add Player');
      }
    } catch (err) {
      console.warn(err);
      showBanner('none', 'Failed To Add Player: Network Error');
    }
  };

  // Multi-Game Waitlist Signup (P1-1) with callback-safe ConfirmDialog duplicate guard
  const handleAddWalkIn = async (playerData) => {
    const gamesToJoin = Array.isArray(playerData.games) && playerData.games.length > 0
      ? playerData.games
      : [playerData.game_type || 'NLH $1/$3'];

    const nameNorm = (playerData.player_name || '').trim().toLowerCase();
    const duplicate = waitlists.find(w =>
      (w.status === 'waiting' || w.status === 'called') &&
      (w.player_name || '').trim().toLowerCase() === nameNorm
    );
    if (duplicate) {
      requestConfirm(
        `${titleCase(playerData.player_name)} Is Already On ${String(duplicate.game_type || '').toUpperCase()} ${duplicate.stakes || ''}. Add To Selected Lists Anyway?`,
        () => submitAddWalkIn(playerData, gamesToJoin),
        { confirmLabel: 'Add Player', cancelLabel: 'Cancel', variant: 'info' }
      );
      return;
    }

    await submitAddWalkIn(playerData, gamesToJoin);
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
              max_seats: 9,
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
        console.warn('Add game table error:', err);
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
    setMoveLoading(mmGame.id);
    try {
      const res = await commanderFetch('/api/commander/games/must-move-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ must_move_game_id: mmGame.id, target_game_id: targetGame.id })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showBanner('none', extractApiError(json, `Move Failed (${res.status})`));
        return;
      }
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
  const activeWaitlist = waitlists.filter(w => w && (w.status === 'waiting' || w.status === 'called'));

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
  const filteredWaitlist = activeWaitlist.filter(w => {
    const src = resolveEntrySource(w);
    if (sourceFilter !== 'all' && src !== sourceFilter) return false;
    if (searchLower) {
      const nameMatch = String(w.player_name || '').toLowerCase().includes(searchLower);
      const phoneMatch = String(w.player_phone || '').toLowerCase().includes(searchLower);
      const noteMatch = String(w.notes || '').toLowerCase().includes(searchLower);
      if (!nameMatch && !phoneMatch && !noteMatch) return false;
    }
    return true;
  });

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
    const gameType = (t.game_type || activeGame?.game_type || '').toUpperCase();
    const stakes = (t.stakes || activeGame?.stakes || '').trim();
    if (!gameType) return;
    ensureColumn(stakes ? `${gameType} ${stakes}` : gameType);
  });
  filteredWaitlist.forEach(w => {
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

  const getTableNums = (gameLabel) => {
    const { gameType, stakes: rawStakes } = parseGameLabel(gameLabel);
    const cleanStakes = normStakes(rawStakes);
    return tables
      .filter(t => {
        if (!t || t.is_active === false || t.status === 'maintenance') return false;
        const games = Array.isArray(t.commander_games) ? t.commander_games : [];
        const activeGame = games.find(g => g && g.status !== 'closed') || games[0];
        const tGame = (t.game_type || activeGame?.game_type || '').toUpperCase();
        const tStakes = normStakes(t.stakes || activeGame?.stakes || '');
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

  let gameEntries = Object.entries(waitlistByGame);
  if (searchLower || sourceFilter !== 'all') {
    gameEntries = gameEntries.filter(([, entries]) => entries.length > 0);
  }

  // ── PAGINATION ─────────────────────────────────────────────────
  const totalPages = Math.max(1, Math.ceil(gameEntries.length / GAMES_PER_PAGE));
  const visibleGames = gameEntries.slice(
    currentPage * GAMES_PER_PAGE,
    (currentPage + 1) * GAMES_PER_PAGE
  );

  useEffect(() => {
    if (totalPages <= 1 || rotatePaused) return;
    if (selectedPlayer || seatModal || showAddWalkIn || showTableChanges || showSettings || searchLower) return;
    const timer = setInterval(() => {
      setCurrentPage(prev => (prev + 1) % totalPages);
    }, ROTATE_INTERVAL);
    return () => clearInterval(timer);
  }, [totalPages, rotatePaused, selectedPlayer, seatModal, showAddWalkIn, showTableChanges, showSettings, searchLower]);

  useEffect(() => {
    if (currentPage >= totalPages) setCurrentPage(0);
  }, [totalPages, currentPage]);

  // Ticker
  const tickerParts = [];
  if (breakTables.length > 0) tickerParts.push(`BREAK ${breakTables.join('--')}`);
  if (custom.tickerMessage) tickerParts.push(custom.tickerMessage);
  else tickerParts.push('Download The Smarter Poker App For Live Waitlist Updates');
  tickerParts.push(`${totalWaiting} Players Currently Waiting`);
  const NBSP = String.fromCharCode(160);
  const tickerMessage = tickerParts.join(`   ${NBSP}${NBSP}${NBSP}-${NBSP}${NBSP}${NBSP}   `);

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

  return (
    <>
      <SEOHead title="The Board - Poker Waiting List" noindex={true} />
      <div style={{ minHeight: '100vh', background: c.bgColor, color: c.textColor, fontFamily: "var(--font-inter), 'Segoe UI', sans-serif", display: 'flex', flexDirection: 'column' }}>

        {/* ═══ TOP BAR ═══ */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 16px', borderBottom: `2px solid ${c.borderColor}44`, background: c.cardBgColor }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '0 0 auto' }}>
            <button type="button" onClick={() => router.back()} aria-label="Go Back" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '6px', display: 'flex', alignItems: 'center' }}>
              <ArrowLeft size={18} color={c.accentColor} />
            </button>
            {c.logoUrl && <img src={c.logoUrl} alt="Club Logo" style={{ height: '56px', width: 'auto', borderRadius: '6px', objectFit: 'contain' }} loading="lazy" />}
            <span style={{ fontSize: '20px', fontWeight: 700, color: c.accentColor, letterSpacing: '0.5px', textTransform: 'uppercase', maxWidth: '240px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {venueName || 'Poker Room'}
            </span>
          </div>
          <div style={{ flex: 1, textAlign: 'center' }}>
            <span style={{ fontSize: '30px', fontWeight: 800, color: c.accentColor, letterSpacing: '3px', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
              Poker Waiting List
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: '0 0 auto' }}>
            <span style={{ fontSize: '12px', color: `${c.textColor}99`, textAlign: 'right', lineHeight: '1.3', letterSpacing: '0.3px', textTransform: 'uppercase' }}>
              Powered By<br /><strong>Club Commander</strong>
            </span>
          </div>
        </div>

        {/* ═══ CONTROLS & TABLE CAPTAIN FILTER BAR ═══ */}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '8px 16px', borderBottom: `1px solid ${c.borderColor}33`, background: c.cardBgColor }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '15px', color: `${c.textColor}BB`, fontWeight: 700 }}>
              {totalWaiting} Waiting · {totalCalled} Called · {gameEntries.length} Game{gameEntries.length !== 1 ? 's' : ''}
            </span>
            <Pagination
              currentPage={currentPage + 1}
              totalPages={totalPages}
              onPageChange={(p) => setCurrentPage(p - 1)}
            />
            {totalPages > 1 && (
              <button
                type="button"
                onClick={() => setRotatePaused(p => !p)}
                title={rotatePaused ? 'Resume Auto-Rotate' : 'Pause Auto-Rotate'}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '6px 10px',
                  borderRadius: '6px', background: rotatePaused ? '#0C55C0' : '#0F2236',
                  border: `1px solid ${c.borderColor}`, color: '#F2F7FF', fontSize: '12px', fontWeight: 700, cursor: 'pointer'
                }}
              >
                {rotatePaused ? <Play size={13} /> : <Pause size={13} />}
                {rotatePaused ? 'Paused' : 'Auto'}
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setShowTableChanges(true)}
              style={{
                ...makeBtn(c),
                background: tableChangeEntries.length > 0 ? 'rgba(34,211,238,0.18)' : '#0F2236',
                border: `2px solid ${tableChangeEntries.length > 0 ? '#22D3EE' : c.borderColor}`,
                color: '#22D3EE',
                fontSize: '13px', padding: '7px 12px'
              }}
            >
              <ArrowRightLeft size={15} /> Table Changes ({tableChangeEntries.length})
            </button>
            <button
              type="button"
              onClick={() => { setAddDefaultSource('walk_in'); setAddGameType(''); setShowAddWalkIn(true); }}
              style={{ ...makeBtn(c), fontSize: '13px', padding: '7px 14px' }}
            >
              <UserPlus size={15} /> Add Player
            </button>
            <button
              type="button"
              onClick={() => setShowAddGame(true)}
              style={{ ...makeBtn(c), fontSize: '13px', padding: '7px 12px', background: `${c.accentColor}22`, border: `1px solid ${c.accentColor}`, color: c.accentColor }}
            >
              <Plus size={15} /> Add Game
            </button>
            <button
              type="button"
              onClick={() => { preSettingsCustomRef.current = custom; setShowSettings(true); }}
              style={{ ...makeBtn(c), padding: '7px 10px' }}
              title="Customize Desk"
              aria-label="Customize Desk"
            >
              <Settings size={16} />
            </button>
          </div>
        </div>

        {/* ═══ LAZY-LOADED DESK POWER PANEL (PA VOICE, ETA PILLS, AI GAME-START RADAR) ═══ */}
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

        {/* ═══ SEARCH + SOURCE FILTER STRIP ═══ */}
        <div style={{
          display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px',
          padding: '6px 16px', background: '#071422', borderBottom: `1px solid ${c.borderColor}33`
        }}>
          <div style={{ position: 'relative', minWidth: '200px', flex: '0 1 260px' }}>
            <Search size={14} color="#9FB3C8" style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }} />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search Player Or Phone (/)"
              aria-label="Search Waitlist Players"
              style={{
                width: '100%', height: '34px', padding: '0 28px 0 30px',
                background: '#0F2236', border: `1px solid ${c.borderColor}`,
                borderRadius: '6px', color: '#F2F7FF', fontSize: '13px', outline: 'none', boxSizing: 'border-box'
              }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear Search"
                style={{
                  position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)',
                  background: 'none', border: 'none', color: '#9FB3C8', cursor: 'pointer', padding: '2px'
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
            {SOURCE_FILTERS.map(f => {
              const active = sourceFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSourceFilter(f.id)}
                  style={{
                    padding: '5px 10px', borderRadius: '6px', fontSize: '12px', fontWeight: 700,
                    cursor: 'pointer',
                    background: active ? c.accentColor : '#0F2236',
                    color: active ? '#040D18' : '#BDD0E2',
                    border: `1px solid ${active ? c.accentColor : c.borderColor}`
                  }}
                >
                  {f.label}
                </button>
              );
            })}
          </div>
        </div>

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
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '80px 20px' }}>
            <Users size={40} color={`${c.textColor}33`} />
            <p style={{ color: `${c.textColor}88`, marginTop: '12px', fontSize: '16px', fontWeight: 600 }}>
              {searchLower || sourceFilter !== 'all'
                ? 'No Waitlist Players Match Current Filter'
                : 'No Games - Tap "Add Game" To Create An Interest List'}
            </p>
          </div>
        ) : (
          <div style={{ flex: 1, display: 'flex', padding: '12px 16px', gap: '4px', alignItems: 'stretch', overflowX: 'auto' }}>
            {visibleGames.map(([gameLabel, entries]) => {
              const tableNums = getTableNums(gameLabel);

              // Find must-move chain for this game using NORMALIZED stakes and multi-word safe parser
              const mmGroups = Array.isArray(mustMoveData?.must_move_groups) ? mustMoveData.must_move_groups : [];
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
                <div
                  key={gameLabel}
                  style={{
                    display: 'flex', gap: '4px',
                    flex: mmTables.length > 0 ? `0 0 calc(${25 * (1 + mmTables.length * 0.6)}% - 4px)` : '0 0 calc(25% - 4px)',
                    minWidth: mmTables.length > 0 ? '340px' : '220px'
                  }}
                >
                  {/* ═══ WAITLIST COLUMN ═══ */}
                  <div style={{ flex: '1 1 0', minWidth: '200px', border: `3px solid ${c.borderColor}`, borderRadius: '6px', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    {/* Column Header - Click to Edit */}
                    <div
                      onClick={() => {
                        const parsed = parseGameLabel(gameLabel);
                        setEditGame({ oldLabel: gameLabel, gameType: parsed.gameType, stakes: parsed.stakes });
                      }}
                      style={{
                        padding: '12px 10px', textAlign: 'center', fontWeight: 800, fontSize: '24px',
                        color: '#FFFFFF', textTransform: 'uppercase', letterSpacing: '1px',
                        background: headerGradient, textShadow: '0 2px 4px rgba(0,0,0,0.5)',
                        borderBottom: headerBorderBottom, cursor: 'pointer'
                      }}
                      title="Click To Edit Game Name & Stakes"
                    >
                      {gameLabel}
                    </div>

                    {/* Active Table Numbers Sub-Row */}
                    <div style={{ padding: '5px 8px', textAlign: 'center', fontSize: '13px', color: `${c.textColor}AA`, borderBottom: `1px solid ${c.borderColor}55`, background: c.cardBgColor, fontWeight: 700, letterSpacing: '0.5px' }}>
                      {tableNums.length > 0 ? tableNums.map((tn, i) => (
                        <span key={tn}>
                          {i > 0 && ' · '}
                          <span style={{ color: i === 0 ? c.accentColor : `${c.textColor}88` }}>
                            T{tn}{tableNums.length > 1 ? (i === 0 ? ' Main' : ' Feeder') : ''}
                          </span>
                        </span>
                      )) : 'Interest List'}
                    </div>

                    {/* Player Rows */}
                    <div style={{ flex: 1, background: c.bgColor }}>
                      {entries.map((entry, entryIdx) => {
                        const isCalled = entry.status === 'called';
                        const isSelected = selectedPlayer?.id === entry.id;
                        const source = resolveEntrySource(entry);
                        const badgeMeta = getSourceBadgeMeta(source);
                        const isCheckedIn = !!entry.checked_in_at;
                        const isRemoteHold = (source === 'web' || source === 'call_in' || source === 'phone') && !isCheckedIn;
                        const displayNote = cleanDisplayNotes(entry.notes);

                        // Call-In / Web arrival hold countdown (60 min)
                        const arrivalRemainingMs = isRemoteHold && nowMs && entry.created_at
                          ? (new Date(entry.created_at).getTime() + 60 * 60 * 1000) - nowMs
                          : null;
                        const isArrivalExpired = arrivalRemainingMs !== null && arrivalRemainingMs <= 0;

                        // Called seat hold countdown (venue callTimeoutMinutes, live mm:ss)
                        const calledRemainingMs = isCalled && nowMs && entry.last_called_at
                          ? (new Date(entry.last_called_at).getTime() + callTimeoutMinutes * 60 * 1000) - nowMs
                          : null;
                        const isCallUrgent = calledRemainingMs !== null && calledRemainingMs <= 2 * 60 * 1000;

                        return (
                          <div key={entry.id}>
                            <div
                              onClick={() => setSelectedPlayer(isSelected ? null : entry)}
                              style={{
                                padding: '8px 10px',
                                borderBottom: `1px solid ${c.bgColor === '#000000' ? '#132A42' : c.borderColor + '22'}`,
                                cursor: 'pointer', display: 'flex', alignItems: 'center',
                                justifyContent: 'space-between', gap: '6px',
                                backgroundColor: isCalled
                                  ? `${c.accentColor}16`
                                  : isArrivalExpired
                                    ? 'rgba(239,68,68,0.1)'
                                    : isSelected
                                      ? 'rgba(134,218,255,0.08)'
                                      : 'transparent'
                              }}
                            >
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0, flex: 1 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                  <span style={{
                                    fontSize: `${c.playerFontSize}px`, fontWeight: 700, letterSpacing: '0.2px',
                                    color: isCalled ? c.accentColor : isArrivalExpired ? '#F87171' : c.textColor,
                                    lineHeight: 1.15
                                  }}>
                                    {titleCase(entry.player_name)}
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
                                  {isRemoteHold && arrivalRemainingMs !== null && (
                                    <span style={{
                                      fontSize: '11px', fontWeight: 700,
                                      color: isArrivalExpired ? '#F87171' : arrivalRemainingMs <= 10 * 60 * 1000 ? '#22D3EE' : '#9FB3C8',
                                      display: 'inline-flex', alignItems: 'center', gap: '3px'
                                    }}>
                                      <Clock size={11} />
                                      {isArrivalExpired ? 'Expired' : `${Math.ceil(arrivalRemainingMs / 60000)}m`}
                                    </span>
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

                              {isCalled && (
                                <span style={{
                                  fontSize: '12px', fontWeight: 800, flexShrink: 0,
                                  color: isCallUrgent ? '#FFFFFF' : '#040D18',
                                  background: isCallUrgent ? '#EF4444' : c.accentColor,
                                  padding: '3px 7px', borderRadius: '4px', letterSpacing: '0.4px',
                                  display: 'inline-flex', alignItems: 'center', gap: '4px'
                                }}>
                                  <Clock size={11} />
                                  {calledRemainingMs !== null ? formatCountdownMMSS(calledRemainingMs) : 'Called'}
                                </span>
                              )}
                            </div>

                            {/* Expanded Action Bar */}
                            {isSelected && (
                              <div style={{
                                display: 'flex', padding: '8px 10px', gap: '6px',
                                background: '#0A1829', borderBottom: `2px solid ${c.borderColor}`,
                                flexWrap: 'wrap'
                              }}>
                                {!isCheckedIn && (
                                  <button
                                    type="button"
                                    disabled={actionLock === entry.id}
                                    onClick={(e) => { e.stopPropagation(); handleCheckIn(entry); }}
                                    style={makeActionBtnGreen()}
                                  >
                                    <CheckCircle size={14} /> Mark Arrived
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); handleCall(entry); }}
                                  disabled={callLoading === entry.id || actionLock === entry.id}
                                  style={makeActionBtn(c)}
                                >
                                  {callLoading === entry.id ? <Loader2 size={14} className="animate-spin" /> : <PhoneCall size={14} />}
                                  {isCalled ? 'Re-Call SMS' : 'Call SMS'}
                                </button>
                                {isCalled && (
                                  <button
                                    type="button"
                                    disabled={actionLock === entry.id}
                                    onClick={(e) => { e.stopPropagation(); handleHoldExtend(entry, 5); }}
                                    style={makeActionBtn(c)}
                                  >
                                    <Clock size={14} /> Hold +5m
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={actionLock === entry.id}
                                  onClick={(e) => { e.stopPropagation(); setSeatModal(entry); }}
                                  style={makeActionBtnGreen()}
                                >
                                  <Armchair size={14} /> Seat Player
                                </button>
                                <button
                                  type="button"
                                  disabled={actionLock === entry.id}
                                  onClick={(e) => { e.stopPropagation(); handlePass(entry); }}
                                  style={makeActionBtn(c)}
                                >
                                  <SkipForward size={14} /> Pass
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const spoken = announceSeatReady({
                                      playerName: entry.player_name,
                                      gameLabel: `${String(entry.game_type || '').toUpperCase()} ${entry.stakes || ''}`.trim(),
                                      stakes: entry.stakes,
                                      force: true
                                    });
                                    showBanner(
                                      'sent',
                                      spoken
                                        ? `PA Announced For ${titleCase(entry.player_name)}`
                                        : `PA Chime Played For ${titleCase(entry.player_name)}`
                                    );
                                  }}
                                  style={{ ...makeActionBtn(c), borderColor: '#22D3EE', color: '#22D3EE' }}
                                >
                                  <Volume2 size={14} /> Announce PA
                                </button>
                                <button
                                  type="button"
                                  disabled={actionLock === entry.id || isCalled || entryIdx === 0 || !sameSortTier(entry, entries[entryIdx - 1])}
                                  onClick={(e) => { e.stopPropagation(); handleReorder(entry, 'up', entries); }}
                                  aria-label="Move Up"
                                  style={{ ...makeActionBtn(c), padding: '7px 10px', opacity: (isCalled || entryIdx === 0 || !sameSortTier(entry, entries[entryIdx - 1])) ? 0.4 : 1 }}
                                >
                                  <ArrowUp size={14} /> Move Up
                                </button>
                                <button
                                  type="button"
                                  disabled={actionLock === entry.id || isCalled || entryIdx === entries.length - 1 || !sameSortTier(entry, entries[entryIdx + 1])}
                                  onClick={(e) => { e.stopPropagation(); handleReorder(entry, 'down', entries); }}
                                  aria-label="Move Down"
                                  style={{ ...makeActionBtn(c), padding: '7px 10px', opacity: (isCalled || entryIdx === entries.length - 1 || !sameSortTier(entry, entries[entryIdx + 1])) ? 0.4 : 1 }}
                                >
                                  <ArrowDown size={14} /> Move Down
                                </button>
                                {isCalled && (
                                  <button
                                    type="button"
                                    disabled={actionLock === entry.id}
                                    onClick={(e) => { e.stopPropagation(); handleNoShow(entry); }}
                                    style={makeActionBtnRed()}
                                  >
                                    <UserX size={14} /> No-Show
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={actionLock === entry.id}
                                  onClick={(e) => { e.stopPropagation(); handleRemove(entry); }}
                                  aria-label="Remove Player"
                                  style={makeActionBtnRed()}
                                >
                                  <Trash2 size={14} /> Remove
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* Join Wait List CTA */}
                    <div style={{ padding: '8px', background: c.cardBgColor, borderTop: `1px solid ${c.borderColor}44`, marginTop: 'auto' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setAddGameType(gameLabel);
                          setAddDefaultSource('walk_in');
                          setShowAddWalkIn(true);
                        }}
                        style={{
                          width: '100%', padding: '11px 8px', fontSize: '15px', fontWeight: 800,
                          letterSpacing: '1px', textTransform: 'uppercase',
                          background: `linear-gradient(180deg, ${lighten(c.headerColor, 15)}, ${c.headerColor})`,
                          border: `2px solid ${c.accentColor}`,
                          borderRadius: '6px', color: '#FFFFFF', cursor: 'pointer',
                          boxShadow: `0 2px 8px ${c.accentColor}33`,
                          textShadow: '0 1px 3px rgba(0,0,0,0.5)'
                        }}
                      >
                        Join Wait List
                      </button>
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
                          flex: '0 0 180px', minWidth: '150px',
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
                </div>
              );
            })}
          </div>
        )}

        {/* ═══ PAGE DOTS ═══ */}
        {totalPages > 1 && (
          <div style={{ display: 'flex', justifyContent: 'center', gap: '6px', padding: '6px 0', background: c.cardBgColor }}>
            {Array.from({ length: totalPages }, (_, i) => (
              <span
                key={i}
                onClick={() => setCurrentPage(i)}
                style={{
                  width: '8px', height: '8px', borderRadius: '50%',
                  cursor: 'pointer', transition: 'all 0.2s',
                  background: i === currentPage ? c.accentColor : `${c.textColor}33`,
                  transform: i === currentPage ? 'scale(1.3)' : 'scale(1)'
                }}
              />
            ))}
          </div>
        )}

        {/* ═══ SCROLLING TICKER ═══ */}
        <div style={{ padding: '16px 0', borderTop: `2px solid ${c.borderColor}55`, background: c.cardBgColor, overflow: 'hidden', whiteSpace: 'nowrap', position: 'relative' }}>
          <div style={{ display: 'inline-flex', animation: 'tickerScroll 30s linear infinite' }}>
            <span style={{ fontSize: '36px', color: c.accentColor, fontWeight: 700, letterSpacing: '1px', paddingRight: '150px', whiteSpace: 'nowrap' }}>{tickerMessage}</span>
            <span style={{ fontSize: '36px', color: c.accentColor, fontWeight: 700, letterSpacing: '1px', paddingRight: '150px', whiteSpace: 'nowrap' }}>{tickerMessage}</span>
          </div>
        </div>

        {/* ═══ DEALER PUSH & BREAK TICKER ═══ */}
        <DealerTicker
          accentColor={c.accentColor}
          bgColor={c.cardBgColor}
          fontSize={24}
          borderColor={c.borderColor}
          speed={20}
          showBorder={true}
        />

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
                    <h3 style={{ fontSize: '18px', fontWeight: 700, color: c.accentColor, margin: 0 }}>Seat Player</h3>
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
                  ) : tablesWithOpen.map((table, tIdx) => {
                    const maxSeats = table.max_seats || 9;
                    const seats = Array.isArray(table.seats) ? table.seats : [];
                    const isMain = tIdx === 0 && tablesWithOpen.length > 1;
                    const isFeeder = tIdx > 0 && tablesWithOpen.length > 1;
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
                      <div key={table.id || table.table_number} style={{ background: '#0A1829', borderRadius: '12px', border: `1px solid ${c.borderColor}`, marginBottom: '12px', overflow: 'hidden' }}>
                        <div style={{ padding: '10px 16px', background: 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)', color: '#FFFFFF', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div>
                            <div style={{ fontSize: '15px', fontWeight: 800 }}>Table {table.table_number}</div>
                            <div style={{ fontSize: '12px', opacity: 0.92 }}>{tGame} · {tStakes} · {maxSeats}-Max</div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            {isMain && <span style={{ padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700, background: 'rgba(255,255,255,0.25)', marginRight: 6 }}>Main</span>}
                            {isFeeder && <span style={{ padding: '3px 10px', borderRadius: 12, fontSize: 11, fontWeight: 700, background: 'rgba(255,255,255,0.15)', border: '1px solid rgba(255,255,255,0.3)', marginRight: 6 }}>Feeder</span>}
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
            onClose={() => setShowAddWalkIn(false)}
            activeTables={activeTables}
            venueGameTypes={venueGameTypes}
            custom={custom}
            defaultGame={addGameType}
            defaultSource={addDefaultSource}
          />
        )}

        {/* ═══ LAZY-LOADED TABLE CHANGE QUEUE DRAWER ═══ */}
        {showTableChanges && (
          <TableChangeDrawer
            entries={tableChangeEntries}
            nowMs={nowMs}
            custom={custom}
            actionLock={actionLock}
            onClose={() => setShowTableChanges(false)}
            onAddNew={() => {
              setShowTableChanges(false);
              setAddDefaultSource('table_change');
              setShowAddWalkIn(true);
            }}
            onCall={handleCall}
            onSeat={(entry) => { setShowTableChanges(false); setSeatModal(entry); }}
            onRemove={handleRemove}
            onReorder={(entry, dir) => handleReorder(entry, dir, tableChangeEntries)}
          />
        )}

        {/* ═══ EDIT GAME MODAL ═══ */}
        {editGame && (
          <div onClick={() => setEditGame(null)} style={overlayStyle}>
            <div onClick={e => e.stopPropagation()} style={{ ...modalStyle(c), maxWidth: '400px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
                <h3 style={{ fontSize: '18px', fontWeight: 700, color: c.accentColor, margin: 0 }}>Edit Game</h3>
                <button type="button" onClick={() => setEditGame(null)} aria-label="Close Edit Game Modal" style={modalCloseStyle(c)}><X size={16} /></button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div>
                  <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Game Type</label>
                  <input
                    value={editGame.gameType}
                    onChange={e => setEditGame(prev => ({ ...prev, gameType: e.target.value }))}
                    placeholder="NLH, PLO, Etc."
                    style={{ ...formInputStyle(c), textTransform: 'uppercase' }}
                    autoFocus
                  />
                </div>
                <div>
                  <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Stakes</label>
                  <input
                    value={editGame.stakes}
                    onChange={e => setEditGame(prev => ({ ...prev, stakes: e.target.value }))}
                    placeholder="$1/$3, $2/$5, Etc."
                    style={formInputStyle(c)}
                  />
                </div>
                <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                  <button type="button" onClick={() => setEditGame(null)} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: '#132A42', color: '#F2F7FF', border: `1px solid ${c.borderColor}` }}>Cancel</button>
                  <button type="button" onClick={handleRenameGame} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: c.accentColor, color: '#040D18', fontWeight: 800 }}>Save</button>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoveGame(editGame.oldLabel)}
                  style={{ ...makeBtn(c), width: '100%', justifyContent: 'center', background: 'rgba(239,68,68,0.15)', border: '1px solid #EF4444', color: '#F87171', fontWeight: 700, marginTop: '6px' }}
                >
                  <Trash size={15} /> Remove This Game
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ═══ ADD GAME MODAL ═══ */}
        {showAddGame && (
          <div onClick={() => setShowAddGame(false)} style={overlayStyle}>
            <div onClick={e => e.stopPropagation()} style={{ ...modalStyle(c), maxWidth: '400px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
                <h3 style={{ fontSize: '18px', fontWeight: 700, color: c.accentColor, margin: 0 }}>Add Game / Interest List</h3>
                <button type="button" onClick={() => setShowAddGame(false)} aria-label="Close Add Game Modal" style={modalCloseStyle(c)}><X size={16} /></button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div>
                  <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Game Type</label>
                  <input
                    value={newGameType}
                    onChange={e => setNewGameType(e.target.value)}
                    placeholder="NLH, PLO, Etc."
                    style={{ ...formInputStyle(c), textTransform: 'uppercase' }}
                    autoFocus
                  />
                </div>
                <div>
                  <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Stakes</label>
                  <input
                    value={newGameStakes}
                    onChange={e => setNewGameStakes(e.target.value)}
                    placeholder="$1/$3, $2/$5, Etc."
                    style={formInputStyle(c)}
                  />
                </div>
                <div>
                  <label style={{ fontSize: '13px', color: '#BDD0E2', marginBottom: '4px', display: 'block' }}>Table Number (Optional)</label>
                  <input
                    value={newGameTable}
                    onChange={e => setNewGameTable(e.target.value)}
                    placeholder="Table Number"
                    type="number"
                    min="1"
                    style={formInputStyle(c)}
                  />
                </div>
                <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                  <button type="button" onClick={() => setShowAddGame(false)} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: '#132A42', color: '#F2F7FF', border: `1px solid ${c.borderColor}` }}>Cancel</button>
                  <button type="button" onClick={handleAddGame} disabled={!newGameType.trim() || !newGameStakes.trim()} style={{ ...makeBtn(c), flex: 1, justifyContent: 'center', background: c.accentColor, color: '#040D18', fontWeight: 800, opacity: (!newGameType.trim() || !newGameStakes.trim()) ? 0.5 : 1 }}>Add Game</button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ═══ SETTINGS MODAL ═══ */}
        {showSettings && (
          <DeskSettingsModal
            custom={custom}
            onSave={(newCustom) => { preSettingsCustomRef.current = null; saveCustomization(newCustom); setShowSettings(false); }}
            onClose={() => { preSettingsCustomRef.current = null; setShowSettings(false); }}
            onUpdate={setCustom}
          />
        )}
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
        @keyframes tickerScroll {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
      `} />
    </>
  );
}

// ══════════════════════════════════════════════════════════════════
// DESK SETTINGS MODAL (P0-3: PIN-safe base64 logo upload + Cancel snapshot revert)
// ══════════════════════════════════════════════════════════════════
function DeskSettingsModal({ custom, onSave, onClose, onUpdate }) {
  const initialCustomRef = useRef({ ...DEFAULT_CUSTOM, ...custom });
  const [draft, setDraft] = useState({ ...DEFAULT_CUSTOM, ...custom });
  const [activeTab, setActiveTab] = useState('colors');
  const [newGame, setNewGame] = useState('');
  const [uploading, setUploading] = useState(false);
  const [toast, setToast] = useState(null);
  const logoInputRef = useRef(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const handleCancel = () => {
    onUpdate(initialCustomRef.current);
    onClose();
  };

  // P0-3: Upload via commanderFetch('/api/commander/settings/logo') as base64 JSON (works for PIN staff!)
  const handleLogoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setToast({ type: 'error', text: 'File Too Large. Maximum 5MB.' });
      return;
    }
    setUploading(true);
    try {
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
          contentType: file.type || 'image/png'
        })
      });
      const json = await res.json().catch(() => ({}));
      const uploadedUrl = apiData(json).club_logo_url || json.url;
      if (res.ok && json.success && uploadedUrl) {
        update('logoUrl', uploadedUrl);
        setToast({ type: 'success', text: 'Club Logo Uploaded' });
      } else {
        setToast({ type: 'error', text: `Upload Failed: ${extractApiError(json, `Request Failed (${res.status})`)}` });
      }
    } catch (err) {
      console.warn('Logo upload error:', err);
      setToast({ type: 'error', text: 'Upload Failed' });
    } finally {
      setUploading(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  };

  const update = (field, value) => {
    const next = { ...draft, [field]: value };
    setDraft(next);
    onUpdate(next);
  };

  const tabs = [
    { id: 'colors', label: 'Colors' },
    { id: 'branding', label: 'Logo & Branding' },
    { id: 'games', label: 'Game Types' }
  ];

  const colorFields = [
    { key: 'headerColor', label: 'Column Header' },
    { key: 'accentColor', label: 'Accent' },
    { key: 'bgColor', label: 'Background' },
    { key: 'cardBgColor', label: 'Bar Background' },
    { key: 'textColor', label: 'Player Text' },
    { key: 'borderColor', label: 'Borders' }
  ];

  return (
    <div style={overlayStyle} onClick={handleCancel}>
      <div style={{ background: '#0A1829', border: '1px solid #2A4560', borderRadius: '12px', width: '100%', maxWidth: '520px', maxHeight: '85vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div style={{ padding: '16px 20px', borderBottom: '1px solid #2A4560', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <Settings size={20} color="#86DAFF" />
            <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#F2F7FF' }}>Desk Customization</h3>
          </div>
          <button type="button" onClick={handleCancel} aria-label="Close Settings" style={{ width: '32px', height: '32px', borderRadius: '6px', background: '#132A42', border: '1px solid #2A4560', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#BDD0E2' }}>
            <X size={16} />
          </button>
        </div>

        {/* Tabs */}
        <div style={{ display: 'flex', borderBottom: '1px solid #2A4560', background: '#040D18' }}>
          {tabs.map(t => (
            <button key={t.id} type="button" onClick={() => setActiveTab(t.id)}
              style={{
                flex: 1, padding: '10px 8px', background: 'transparent', border: 'none',
                borderBottom: activeTab === t.id ? '2px solid #86DAFF' : '2px solid transparent',
                color: activeTab === t.id ? '#86DAFF' : '#9FB3C8', fontSize: '13px',
                fontWeight: 600, cursor: 'pointer'
              }}>
              {t.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '20px' }}>
          {activeTab === 'colors' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {colorFields.map(cf => (
                <div key={cf.key}>
                  <p style={{ margin: '0 0 2px', fontSize: '14px', fontWeight: 600, color: '#BDD0E2' }}>{cf.label}</p>
                  <SdSwatchPicker label={cf.label} value={draft[cf.key]} onChange={hex => update(cf.key, hex)} />
                </div>
              ))}
              <button type="button" onClick={() => {
                // Reset ONLY colors — preserve gameTypes, logoUrl, tickerMessage, and playerFontSize
                const resetDraft = {
                  ...draft,
                  headerColor: DEFAULT_CUSTOM.headerColor,
                  accentColor: DEFAULT_CUSTOM.accentColor,
                  bgColor: DEFAULT_CUSTOM.bgColor,
                  cardBgColor: DEFAULT_CUSTOM.cardBgColor,
                  textColor: DEFAULT_CUSTOM.textColor,
                  borderColor: DEFAULT_CUSTOM.borderColor,
                };
                setDraft(resetDraft);
                onUpdate(resetDraft);
              }} style={{ marginTop: '8px', padding: '8px 16px', background: '#132A42', border: '1px solid #2A4560', borderRadius: '6px', color: '#BDD0E2', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}>
                Reset Colors To Defaults
              </button>
            </div>
          )}

          {activeTab === 'branding' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, color: '#BDD0E2', marginBottom: '8px' }}>Club Logo</label>
                <input type="file" ref={logoInputRef} accept="image/*" onChange={handleLogoUpload} style={{ display: 'none' }} />
                <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <button
                    type="button"
                    onClick={() => logoInputRef.current?.click()}
                    disabled={uploading}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 20px',
                      background: '#0F2236', border: '2px solid #86DAFF',
                      borderRadius: '8px', color: '#86DAFF', fontSize: '14px', fontWeight: 700,
                      cursor: uploading ? 'wait' : 'pointer', opacity: uploading ? 0.6 : 1
                    }}
                  >
                    {uploading ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
                    {uploading ? 'Uploading...' : 'Upload Logo'}
                  </button>
                  {draft.logoUrl && (
                    <button type="button" onClick={() => update('logoUrl', '')} style={{ padding: '8px 12px', background: 'rgba(239,68,68,0.15)', border: '1px solid #EF4444', borderRadius: '6px', color: '#F87171', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                      Remove
                    </button>
                  )}
                </div>
                {draft.logoUrl && (
                  <div style={{ marginTop: '12px', padding: '16px', background: '#040D18', borderRadius: '8px', border: '1px solid #2A4560', textAlign: 'center' }}>
                    <img src={draft.logoUrl} alt="Logo Preview" style={{ maxHeight: '80px', maxWidth: '240px', objectFit: 'contain' }} onError={e => { e.target.style.display = 'none'; }} />
                  </div>
                )}
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, color: '#BDD0E2', marginBottom: '8px' }}>Ticker Message</label>
                <input
                  type="text"
                  value={draft.tickerMessage}
                  onChange={e => update('tickerMessage', e.target.value)}
                  placeholder="Download The Smarter Poker App For Live Waitlist Updates"
                  style={{ width: '100%', padding: '10px 12px', background: '#0F2236', border: '1px solid #2A4560', borderRadius: '6px', color: '#F2F7FF', fontSize: '14px', boxSizing: 'border-box' }}
                />
              </div>
            </div>
          )}

          {activeTab === 'games' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <p style={{ fontSize: '13px', color: '#9FB3C8', margin: 0 }}>
                Add Custom Game Types. If Empty, Games Auto-Detect From Your Active Tables.
              </p>
              {(draft.gameTypes || []).map((g, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <GripVertical size={16} color="#445E77" />
                  <span style={{ flex: 1, padding: '8px 12px', background: '#0F2236', border: '1px solid #2A4560', borderRadius: '6px', color: '#F2F7FF', fontSize: '14px' }}>{g}</span>
                  <button type="button" aria-label={`Remove ${g}`} onClick={() => {
                    const next = draft.gameTypes.filter((_, idx) => idx !== i);
                    update('gameTypes', next);
                  }} style={{ width: '32px', height: '32px', borderRadius: '6px', background: 'rgba(239,68,68,0.15)', border: '1px solid #EF4444', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#F87171' }}>
                    <Trash size={14} />
                  </button>
                </div>
              ))}
              <div style={{ display: 'flex', gap: '8px' }}>
                <input
                  type="text"
                  value={newGame}
                  onChange={e => setNewGame(e.target.value)}
                  placeholder="NLH $5/$10"
                  onKeyDown={e => {
                    if (e.key === 'Enter' && newGame.trim()) {
                      update('gameTypes', [...(draft.gameTypes || []), newGame.trim()]);
                      setNewGame('');
                    }
                  }}
                  style={{ flex: 1, padding: '8px 12px', background: '#0F2236', border: '1px solid #2A4560', borderRadius: '6px', color: '#F2F7FF', fontSize: '14px' }}
                />
                <button type="button" onClick={() => {
                  if (newGame.trim()) {
                    update('gameTypes', [...(draft.gameTypes || []), newGame.trim()]);
                    setNewGame('');
                  }
                }} style={{ padding: '8px 14px', background: '#86DAFF', color: '#040D18', borderRadius: '6px', border: 'none', fontWeight: 700, fontSize: '13px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <Plus size={14} /> Add
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div style={{ padding: '16px 20px', borderTop: '1px solid #2A4560', display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
          <button type="button" onClick={handleCancel} style={{ padding: '10px 20px', background: '#132A42', border: '1px solid #2A4560', borderRadius: '6px', color: '#BDD0E2', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }}>
            Cancel
          </button>
          <button type="button" onClick={() => onSave(draft)} style={{ padding: '10px 24px', background: '#86DAFF', border: 'none', borderRadius: '6px', color: '#040D18', fontSize: '14px', fontWeight: 700, cursor: 'pointer' }}>
            Save Settings
          </button>
        </div>
      </div>

      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#31A24C' : '#EF4444',
          color: '#FFFFFF', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.45)',
          display: 'flex', alignItems: 'center', gap: 8, maxWidth: 360
        }}>
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss Toast" style={{
            background: 'none', border: 'none', color: '#FFFFFF',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8
          }}>×</button>
        </div>
      )}
    </div>
  );
}

function makeBtn(c) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 14px',
    background: `linear-gradient(180deg, ${lighten(c.cardBgColor, 8)}, ${c.cardBgColor})`,
    border: `2px solid ${c.accentColor}`, borderRadius: '6px', color: c.accentColor,
    fontSize: '14px', fontWeight: 700, cursor: 'pointer',
    boxShadow: `0 2px 8px ${c.accentColor}33`,
    textTransform: 'uppercase', letterSpacing: '0.4px'
  };
}

function makeActionBtn(c) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 11px',
    borderRadius: '6px', border: `1px solid ${c.borderColor}`, fontSize: '13px',
    fontWeight: 700, cursor: 'pointer',
    background: '#132A42', color: '#F2F7FF'
  };
}

function makeActionBtnGreen() {
  return {
    display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 11px',
    borderRadius: '6px', border: '1px solid #31A24C', fontSize: '13px',
    fontWeight: 700, cursor: 'pointer',
    background: 'rgba(49,162,76,0.2)', color: '#4ADE80'
  };
}

function makeActionBtnRed() {
  return {
    display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '7px 11px',
    borderRadius: '6px', border: '1px solid #EF4444', fontSize: '13px',
    fontWeight: 700, cursor: 'pointer',
    background: 'rgba(239,68,68,0.16)', color: '#F87171'
  };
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

function formInputStyle(c) {
  return {
    width: '100%', height: '40px', padding: '0 10px', background: '#0F2236',
    border: `1px solid ${c.borderColor}`, borderRadius: '6px', color: '#F2F7FF',
    fontSize: '14px', outline: 'none', boxSizing: 'border-box'
  };
}
