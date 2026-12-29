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
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
const emitDeskEvent = (method, ...args) => {
  import('../../../src/engine/EventBus')
    .then((m) => m.busEmit?.[method]?.(...args))
    .catch(() => {});
};
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import { Users, Plus, X, CheckCircle, Search } from 'lucide-react';
import dynamic from 'next/dynamic';
import { getVenueId, getStaffData, getStaffSession } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../../src/components/commander/shared/ConfirmModal';
import { titleCase } from '../../../src/lib/commander/formatters';
import { lighten, darken } from '../../../src/lib/commander/colorUtils';
import { legibleText } from '@smarter-poker/commander-shared/lib/commander/sdBlue';
const SdSwatchPicker = dynamic(() => import('../../../src/components/commander/shared/SdSwatchPicker'), { ssr: false });
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
const PageHelp = dynamic(() => import('../../../src/components/commander/shared/PageHelp'), { ssr: false });
import { cashWaitlistProjection } from '../../../src/lib/commander/cashWaitlist';
import { cleanDisplayNotes } from '../../../src/lib/commander/waitlistDisplayNotes';
import { parseGameLabel, deskGameAvailability, gameLabelFromParts, choiceKey, waitlistGameKey, gameChoiceTitles } from '../../../src/lib/commander/waitlistGameChoices';
import { liveGames, gameTables, openSeatsByTable, moveSeatIntent } from '../../../src/lib/commander/waitlistTableView';
import { usePublicWaitlistDetails } from '../../../src/hooks/usePublicWaitlistAccess';
import useVisibilityPolling from '../../../src/hooks/useVisibilityPolling';
import { apiData, readJson } from '../../../src/lib/commander/apiShape';
import { isSamePlayer } from '../../../src/lib/commander/playerIdentity';
import { averageWaitMinutes } from '../../../src/lib/commander/waitEstimateClient';
import useEarnedTierBadges, { badgeForId } from '../../../src/lib/commander/useEarnedTierBadges';
const HostAlertsBar = dynamic(() => import('../../../src/components/commander/shared/HostAlertsBar'), { ssr: false });
const EarnedTierBadge = dynamic(() => import('../../../src/components/commander/shared/EarnedTierBadge'), { ssr: false });
const SatinDialog = dynamic(
  () => import('../../../src/components/commander/shared/Satin').then((m) => m.SatinDialog),
  { ssr: false }
);

const WaitlistDeskBanners = dynamic(() => import('../../../src/components/commander/waitlist/WaitlistDeskBanners'), { ssr: false });
const WaitlistMustMoveColumns = dynamic(() => import('../../../src/components/commander/waitlist/WaitlistMustMoveColumns'), { ssr: false });

const DealerTicker = dynamic(() => import('../../../src/components/commander/shared/DealerTicker'), { ssr: false });
const SkeletonDark = dynamic(() => import('../../../src/components/ui/SkeletonDark'), { ssr: false });
const WaitlistSeatPicker = dynamic(() => import('../../../src/components/commander/waitlist/WaitlistSeatPicker'), { ssr: false });
const AddPlayerModal = dynamic(() => import(/* webpackChunkName: "desk-add" */ '../../../src/components/commander/waitlist/AddPlayerModal'), { ssr: false });
const TableChangeDrawer = dynamic(() => import('../../../src/components/commander/waitlist/TableChangeDrawer'), { ssr: false });
const TableChangeBoardPanel = dynamic(() => import('../../../src/components/commander/waitlist/TableChangeBoardPanel'), { ssr: false });
const DeskPowerPanel = dynamic(() => import('../../../src/components/commander/waitlist/DeskPowerPanel'), { ssr: false });
const WaitlistPriorityDialog = dynamic(() => import('../../../src/components/commander/waitlist/WaitlistPriorityDialog'), { ssr: false });
const CloseGameDialog = dynamic(() => import('../../../src/components/commander/waitlist/CloseGameDialog'), { ssr: false });
// One lazy file for every game tool: see deskGameTools.js.
const gameTools = () => import('../../../src/components/commander/waitlist/deskGameTools');
const MergeGameDialog = dynamic(() => gameTools().then(tools => tools.MergeGameDialog), { ssr: false });
const MergePrompt = dynamic(() => gameTools().then(tools => tools.MergePrompt), { ssr: false });
const UndoMergeBar = dynamic(() => gameTools().then(tools => tools.UndoMergeBar), { ssr: false });
const FeederMoveAlerts = dynamic(() => gameTools().then(tools => tools.FeederMoveAlerts), { ssr: false });
const SplitTableDialog = dynamic(() => gameTools().then(tools => tools.SplitTableDialog), { ssr: false });
const BreakFeederDialog = dynamic(() => gameTools().then(tools => tools.BreakFeederDialog), { ssr: false });
const RunningGameSheet = dynamic(() => gameTools().then(tools => tools.RunningGameSheet), { ssr: false });
const WaitlistSecondaryModals = dynamic(() => import(/* webpackChunkName: "desk-more" */ '../../../src/components/commander/waitlist/WaitlistSecondaryModals'), { ssr: false });
const TableDemandAdvisorPanel = dynamic(() => import('../../../src/components/commander/floor/TableDemandAdvisorPanel'), { ssr: false });
const WaitlistFairnessDrawer = dynamic(() => import('../../../src/components/commander/waitlist/WaitlistFairnessDrawer'), { ssr: false });
const WaitlistHistoryDrawer = dynamic(() => import('../../../src/components/commander/waitlist/WaitlistHistoryDrawer'), { ssr: false });
const TableRuleTagsDrawer = dynamic(() => import('../../../src/components/commander/tables/TableRuleTagsDrawer'), { ssr: false });
const WaitlistQrActionBar = dynamic(() => import('../../../src/components/commander/waitlist/WaitlistQrActionBar'), { ssr: false });
const OfflineDeskOutboxBanner = dynamic(() => import('../../../src/components/commander/shared/OfflineDeskOutboxBanner'), { ssr: false });
const OfflineOutboxAndPrintBridgePanel = dynamic(
  () => import('../../../src/components/commander/system/OfflineOutboxAndPrintBridgePanel'),
  { ssr: false }
);
const FloorPaController = dynamic(
  () => import('../../../src/components/commander/FloorPaController'),
  { ssr: false }
);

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
const triggerTvSeatCallBroadcast = (vid, payload) => {
  if (!vid) return;
  Promise.all([
    import('../../../src/lib/commander/tvRealtime'),
    import('../../../src/lib/commander/displayPrivacy'),
  ])
    .then(([rt, priv]) => {
      const maskedName = priv.displayPlayerName
        ? priv.displayPlayerName(payload?.player_name || '', false)
        : '';
      rt.broadcastTvSignal?.(vid, 'seat_call', {
        ...payload,
        player_name: maskedName,
      });
    })
    .catch(() => {});
};


// Default customization (shared with displays/waitlist.js, #SmarterDesign Standard swatches).
const DEFAULT_CUSTOM = {
  headerColor: '#1054AE',
  accentColor: '#1054AE',
  bgColor: '#040D18',
  cardBgColor: '#0A1829',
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
      return { label: 'Table Change', bg: 'rgba(16, 84, 174,0.18)', border: '#1054AE', color: '#F2F7FF' };
    case 'call_in':
      return { label: 'Call-In', bg: 'rgba(16, 84, 174,0.2)', border: '#1054AE', color: '#F2F7FF' };
    case 'phone':
      return { label: 'Phone', bg: 'rgba(16, 84, 174,0.18)', border: '#1054AE', color: '#F2F7FF' };
    case 'app':
      return { label: 'App', bg: 'rgba(16, 84, 174,0.18)', border: '#1054AE', color: '#F2F7FF' };
    case 'web':
      return { label: 'Web', bg: 'rgba(16, 84, 174,0.22)', border: '#1054AE', color: '#F2F7FF' };
    case 'kiosk':
      return { label: 'Kiosk', bg: 'rgba(16, 84, 174,0.14)', border: '#1054AE', color: '#F2F7FF' };
    default:
      return { label: 'Walk-In', bg: 'rgba(68,94,119,0.25)', border: '#445E77', color: '#BDD0E2' };
  }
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

  useEffect(() => { emitDeskEvent('sessionStart', 'commander-waitlist-desk'); }, []);

  const [tables, setTables] = useState([]);
  const [waitlists, setWaitlists] = useState([]);
  const [cashGames, setCashGames] = useState([]);
  const [venueGameTypes, setVenueGameTypes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [seatModal, setSeatModal] = useState(null);
  const [seatModalPrefs, setSeatModalPrefs] = useState(null);
  const [removeOtherIds, setRemoveOtherIds] = useState([]);
  const [seatIssue, setSeatIssue] = useState(null);
  const [callLoading, setCallLoading] = useState(null);
  const [smsStatus, setSmsStatus] = useState(null);
  const [showAddWalkIn, setShowAddWalkIn] = useState(false);
  const [addDefaultSource, setAddDefaultSource] = useState('walk_in');
  const [addPlayerPrefill, setAddPlayerPrefill] = useState({ name: '', phone: '' });
  const addPrefillLookupCtrlRef = useRef(null);
  const [showTableChanges, setShowTableChanges] = useState(false);
  const [showDemandAdvisor, setShowDemandAdvisor] = useState(false);
  const [showFairnessAudit, setShowFairnessAudit] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showRuleTagsDrawer, setShowRuleTagsDrawer] = useState(false);
  const [showOutboxBridge, setShowOutboxBridge] = useState(false);
  const [showFloorPa, setShowFloorPa] = useState(false);
  const [showLaunchInterest, setShowLaunchInterest] = useState(false);
  const [launchInterestLabel, setLaunchInterestLabel] = useState('');
  const [launchInterestTableNum, setLaunchInterestTableNum] = useState('');
  const [launchInterestMinPlayers, setLaunchInterestMinPlayers] = useState(6);
  const [launchInterestBusy, setLaunchInterestBusy] = useState(false);
  const [failoverBusyId, setFailoverBusyId] = useState(null);
  const [cascadeBusy, setCascadeBusy] = useState(false);
  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [selectedGame, setSelectedGame] = useState('');
  const [showMore, setShowMore] = useState(false);
  const [showAudio, setShowAudio] = useState(false);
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
  const [priorityMove, setPriorityMove] = useState(null);
  const [closeGame, setCloseGame] = useState(null);
  const gameTypesLoaded = useRef(false);
  const [editGame, setEditGame] = useState(null);
  const [mergeGame, setMergeGame] = useState(null);
  const [tableView, setTableView] = useState(null);
  const [etaByGameKey, setEtaByGameKey] = useState({});
  const [splitLists, setSplitLists] = useState([]);
  const [splitGame, setSplitGame] = useState(null);
  const [feederTextOn, setFeederTextOn] = useState(false);
  const [breakFeeder, setBreakFeeder] = useState(null);
  const [lastMerge, setLastMerge] = useState(null);
  const [showAddGame, setShowAddGame] = useState(false);
  const [newGameType, setNewGameType] = useState('');
  const [newGameStakes, setNewGameStakes] = useState('');
  const [newGameTable, setNewGameTable] = useState('');
  const [mustMoveData, setMustMoveData] = useState(null);
  const [moveLoading, setMoveLoading] = useState(null);
  const [actionLock, setActionLock] = useState(null);
  const actionLockRef = useRef(null);
  const moveLoadingRef = useRef(null);
  const renameGameRef = useRef(false);
  const addGameRef = useRef(false);
  const addPlayerBusyRef = useRef(false);
  const removeGameRef = useRef(false);
  const setDeskActionLock = useCallback((val) => {
    actionLockRef.current = val;
    setActionLock(val);
  }, []);
  const [toast, setToast] = useState(null);

  // Search & Source Filter
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('all');
  const searchInputRef = useRef(null);
  const initialCustomRef = useRef(null);
  const waitlistsRef = useRef({ desktop: [], mobile: [] });
  const modalOpen = Boolean(priorityMove || seatModal || showAddWalkIn || showAddGame || closeGame || mergeGame || tableView || splitGame || breakFeeder || editGame || showTableChanges || showSettings || showHistory || showFairnessAudit || showRuleTagsDrawer || showLaunchInterest);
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
          commanderFetch('/api/commander/settings', { signal: controller.signal })
            .catch((err) => { if (err?.name === 'AbortError') throw err; return null; }),
          commanderFetch('/api/commander/game-types', { signal: controller.signal })
            .catch((err) => { if (err?.name === 'AbortError') throw err; return null; })
        ]);
        if (controller.signal.aborted) return;
        if (setRes) {
          const json = (await readJson(setRes)) || {};
          if (controller.signal.aborted) return;
          const settingsPayload = apiData(json);
          setFeederTextOn(settingsPayload?.feeder_move_text_enabled === true);
          if (json.success && settingsPayload.desk_customization) {
            const { normalizeSdColors, DESK_COLOR_KEYS } = await import('../../../src/lib/commander/sdPaletteRuntime');
            if (controller.signal.aborted) return;
            setCustom(prev => ({
              ...prev,
              ...normalizeSdColors(apiData(json).desk_customization, DESK_COLOR_KEYS),
              ...(gameTypesLoaded.current ? { gameTypes: prev.gameTypes } : {})
            }));
          }
          if (json.success) setVenueProfile(settingsPayload.venue_profile || null);
        }
        if (gtRes) {
          const gtJson = (await readJson(gtRes)) || {};
          if (controller.signal.aborted) return;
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

  useEffect(() => () => {
    addPrefillLookupCtrlRef.current?.abort();
    addPrefillLookupCtrlRef.current = null;
  }, []);

  // Member enrollment / scan handoff (?addMember=<id>&name=<name> or ?member_id=<id>&member=<name>)
  useEffect(() => {
    if (!router.isReady) return;
    const rawMemberId = router.query?.addMember ?? router.query?.member_id;
    const rawName = router.query?.name ?? router.query?.member;
    const memberId = String(Array.isArray(rawMemberId) ? rawMemberId[0] : (rawMemberId || '')).trim();
    const nameParam = String(Array.isArray(rawName) ? rawName[0] : (rawName || '')).trim();
    if (!memberId && !nameParam) return;

    setAddPlayerPrefill({ name: nameParam, phone: '' });
    setAddDefaultSource('walk_in');
    setAddGameType('');
    setShowAddWalkIn(true);
    router.replace('/commander/waitlist/desk', undefined, { shallow: true }).catch(() => {});

    if (memberId) {
      addPrefillLookupCtrlRef.current?.abort();
      const controller = new AbortController();
      addPrefillLookupCtrlRef.current = controller;
      commanderFetch(`/api/commander/members/${encodeURIComponent(memberId)}`, { signal: controller.signal })
        .then(async (res) => {
          const json = await readJson(res);
          if (controller.signal.aborted || !res.ok || json?.success === false) return;
          const payload = apiData(json);
          const m = payload.member || payload;
          if (!m || typeof m !== 'object') return;
          const resolvedName = `${m.first_name || ''} ${m.last_name || ''}`.trim();
          const resolvedPhone = String(m.phone || '').trim();
          if (resolvedName || resolvedPhone) {
            setAddPlayerPrefill((prev) => ({
              name: prev.name || resolvedName,
              phone: prev.phone || resolvedPhone,
            }));
          }
        })
        .catch(() => { /* best-effort member phone prefill without blocking modal */ });
    }
  }, [router.isReady, router.query?.addMember, router.query?.member_id, router.query?.name, router.query?.member, router]);

  const saveCustomization = async (newCustom, changedSettings = newCustom) => {
    if (!club.current()) {
      setToast({ type: 'error', text: CLUB_CHANGED });
      return false;
    }
    try {
      const baseline = initialCustomRef.current || custom;
      const deskChanges = { ...changedSettings };
      const expectedGames = baseline.gameTypes || [];
      if (initialCustomRef.current && JSON.stringify(deskChanges.gameTypes) === JSON.stringify(expectedGames)) {
        delete deskChanges.gameTypes;
      }
      const res = await commanderFetch('/api/commander/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ desk_customization: deskChanges,
          ...(Array.isArray(deskChanges.gameTypes) ? { expected_game_types: expectedGames } : {}),
        })
      });
      const json = await res.json().catch(() => ({}));
      if (!club.current()) {
        setToast({ type: 'error', text: CLUB_CHANGED });
        return false;
      }
      if (!res.ok || !json.success) {
        if (res.status === 409 && json.code === 'INTEREST_LIST_CHANGED' && Array.isArray(json.current_game_types)) {
          setCustom({ ...baseline, gameTypes: json.current_game_types });
          if (initialCustomRef.current) {
            initialCustomRef.current = null;
            setShowSettings(false);
          }
        }
        setToast({ type: 'error', text: extractApiError(json, 'Failed To Save Customization') });
        return false;
      }
      const savedGames = apiData(json).desk_customization?.gameTypes;
      setCustom(Array.isArray(savedGames) ? { ...newCustom, gameTypes: savedGames } : newCustom);
      return true;
    } catch (err) {
      console.warn('Failed to save customization:', err);
      setToast({ type: 'error', text: 'Failed To Save Customization. Please Try Again.' });
      return false;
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
    if (!club.current()) return { ok: false, error: CLUB_CHANGED };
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
    const fetchOpts = signal instanceof AbortSignal ? { signal } : {};
    try {
      const staffData = getStaffData();
      const vid = staffData?.venue_id || '';
      if (!vid || !getStaffSession()) {
        setAccessDenied(true);
        setLoading(false);
        return;
      }
      const [tabRes, wlRes, mmRes] = await Promise.all([
        commanderFetch(`/api/commander/tables?venue_id=${vid}`, fetchOpts)
          .catch((err) => { if (err?.name === 'AbortError') throw err; return null; }),
        commanderFetch(`/api/commander/waitlist?venue_id=${vid}&include_call_delivery=1&include_all_active=1`, fetchOpts)
          .catch((err) => { if (err?.name === 'AbortError') throw err; return null; }),
        commanderFetch(`/api/commander/games/must-move-status?venue_id=${vid}`, fetchOpts)
          .catch((err) => { if (err?.name === 'AbortError') throw err; return null; })
      ]);

      const tabJson = tabRes ? ((await readJson(tabRes)) || { success: false }) : { success: false };
      const wlJson = wlRes ? ((await readJson(wlRes)) || { success: false }) : { success: false };
      const mmJson = mmRes ? ((await readJson(mmRes)) || { success: false }) : { success: false };

      if (request !== requestNumber.current || fetchOpts.signal?.aborted) return;
      if ([401, 403].includes(wlRes?.status)) {
        setAccessDenied(true);
        setWaitlists([]);
        setTables([]);
        setCashGames([]);
        setMustMoveData(null);
        setSeatModal(null);
        setSelectedPlayer(null);
        setShowAddWalkIn(false);
        setHoldMinutes(null);
        setSmsStatus(null);
        return;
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

      if (wlJson.success) setCashGames(Array.isArray(wlJson.cash_games) ? wlJson.cash_games : []);
      if ([401, 403].includes(tabRes?.status)) {
        setTables([]);
        setSeatModal(null);
      } else if (tabRes?.ok && tabJson.success) {
        const tabPayload = apiData(tabJson);
        const nextTables = Array.isArray(tabPayload.tables)
          ? tabPayload.tables
          : (Array.isArray(tabJson.data) ? tabJson.data : []);
        setTables(nextTables);
      }
      if ([401, 403].includes(mmRes?.status)) {
        setMustMoveData(null);
      } else if (mmRes?.ok && mmJson.success) {
        setMustMoveData(mmJson.data || null);
      }
      if (wlJson.success) {
        const entries = Array.isArray(wlJson.data) ? wlJson.data : [];
        if (Array.isArray(wlJson.game_types)) {
          gameTypesLoaded.current = true;
          setCustom(prev => ({ ...prev, gameTypes: wlJson.game_types }));
        }
        setWaitlists(entries);
        setNowMs(Date.now());
        setHoldMinutes(Number(wlJson.hold_minutes) > 0 ? Number(wlJson.hold_minutes) : null);
      }
      commanderFetch(`/api/commander/waitlist/eta?venue_id=${encodeURIComponent(vid)}`, fetchOpts)
        .then((r) => (r ? readJson(r) : null))
        .then((etaJson) => {
          if (request !== requestNumber.current || fetchOpts.signal?.aborted || !etaJson?.success) return;
          const gamesList = Array.isArray(apiData(etaJson)?.games) ? apiData(etaJson).games : [];
          const nextMap = {};
          for (const g of gamesList) {
            if (!g?.eta?.label) continue;
            const gt = String(g.game_type || '').trim().toLowerCase();
            const st = normStakes(g.stakes);
            nextMap[`${gt}::${st}`] = g.eta.label;
            if (!nextMap[`${gt}::`]) nextMap[`${gt}::`] = g.eta.label;
          }
          setEtaByGameKey(nextMap);
        })
        .catch(() => {});
    } catch (err) {
      if (request === requestNumber.current && err?.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Network Error Loading Waitlist Desk');
      }
    } finally {
      if (request === requestNumber.current && !fetchOpts.signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchData(controller.signal);
    const onNetwork = () => setOnline(navigator.onLine);
    onNetwork();
    window.addEventListener('online', onNetwork);
    window.addEventListener('offline', onNetwork);
    return () => {
      requestNumber.current += 1;
      controller.abort();
      window.removeEventListener('online', onNetwork);
      window.removeEventListener('offline', onNetwork);
    };
  }, [fetchData]);

  useVisibilityPolling(() => fetchData(), 30000);

  const [venueId] = useState(() => getVenueId());
  const tierBadges = useEarnedTierBadges(venueId, waitlists.map((w) => w?.player_id), updatedAt);
  const publicDetails = usePublicWaitlistDetails(venueId, venueProfile);
  const publicAccess = publicDetails.mode;
  const sync = useCommanderSync(venueId, () => fetchData(), { entities: ['waitlist', 'tables', 'games'] });

  const handleSendSmsBackup = useCallback(async (entry) => {
    if (!venueId || failoverBusyId) return;
    setFailoverBusyId(entry?.id || 'sweep');
    try {
      const payload = entry?.id
        ? { venue_id: venueId, waitlist_id: entry.id, force_manual: true }
        : { venue_id: venueId };
      const res = await commanderFetch('/api/commander/waitlist/process-failover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        showBanner('failed', extractApiError(json, 'Could Not Process SMS Failover'));
        return;
      }
      const d = apiData(json);
      const sent = Number(d?.sent) || 0;
      showBanner(
        'sent',
        sent > 0
          ? (entry?.player_name
              ? `SMS Backup Sent For ${titleCase(entry.player_name)}`
              : `SMS Backup Sent (${sent} Overdue Call${sent === 1 ? '' : 's'} Dispatched)`)
          : 'No Pending Push Calls Eligible For SMS Backup'
      );
      fetchData();
    } catch {
      showBanner('failed', 'Network Error Triggering SMS Backup Failover');
    } finally {
      setFailoverBusyId(null);
    }
  }, [venueId, failoverBusyId, showBanner, fetchData]);

  const handleLaunchInterestList = useCallback(async (rawGameLabel) => {
    if (!venueId || launchInterestBusy || actionLockRef.current) return;
    const chosenLabel = String(rawGameLabel || launchInterestLabel || '').trim();
    const parsed = parseGameLabel(chosenLabel);
    if (!parsed.gameType) {
      showBanner('failed', 'Choose An Interest List Game Before Launching A Table');
      return;
    }
    setLaunchInterestBusy(true);
    try {
      const tblNum = launchInterestTableNum ? Number(launchInterestTableNum) : null;
      const tblObj = tblNum ? tables.find((t) => Number(t?.table_number ?? t?.number) === tblNum) : null;
      const res = await commanderFetch('/api/commander/waitlist/launch-interest-list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          game_type: parsed.gameType,
          stakes: parsed.stakes || '',
          min_players: Number(launchInterestMinPlayers) || 6,
          ...(tblObj?.id ? { table_id: tblObj.id } : {}),
          ...(tblNum ? { table_number: tblNum } : {}),
          ...(holdMinutes ? { hold_minutes: holdMinutes } : {}),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        showBanner('failed', extractApiError(json, 'Could Not Launch Interest List Table'));
        return;
      }
      const d = apiData(json);
      const calledCount = Number(d?.called_count) || 0;
      showBanner(
        'sent',
        `Interest List Table Launched: Called Top ${calledCount} Patron(s) With ${d?.hold_minutes || 15}m Seat Hold`
      );
      setShowLaunchInterest(false);
      await fetchData();
      broadcastChange('waitlist');
      broadcastChange('tables');
      broadcastChange('games');
    } catch {
      showBanner('failed', 'Network Error Launching Interest List Table');
    } finally {
      setLaunchInterestBusy(false);
    }
  }, [venueId, launchInterestBusy, launchInterestLabel, launchInterestTableNum, launchInterestMinPlayers, tables, holdMinutes, showBanner, fetchData]);

  const handleRunCascadePager = useCallback(async () => {
    if (!venueId || cascadeBusy || actionLockRef.current) return;
    setCascadeBusy(true);
    try {
      const res = await commanderFetch('/api/commander/waitlist/cascade-pager', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          ...(holdMinutes ? { hold_minutes: holdMinutes } : {}),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        showBanner('failed', extractApiError(json, 'Could Not Run No-Show Cascade Pager'));
        return;
      }
      const d = apiData(json);
      const expiredCount = Number(d?.expired_count) || 0;
      const promotedCount = Number(d?.promoted_count) || 0;
      showBanner(
        'sent',
        expiredCount > 0 || promotedCount > 0
          ? `No-Show Cascade Pager: ${expiredCount} Expired, ${promotedCount} Promoted To Called`
          : 'No-Show Cascade Pager Checked: No Overdue Seat Calls Found'
      );
      await fetchData();
      broadcastChange('waitlist');
    } catch {
      showBanner('failed', 'Network Error Running No-Show Cascade Pager');
    } finally {
      setCascadeBusy(false);
    }
  }, [venueId, cascadeBusy, holdMinutes, showBanner, fetchData]);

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
    const pid = seatModal?.player_id;
    if (!pid) {
      setSeatModalPrefs(null);
      return undefined;
    }
    let active = true;
    commanderFetch(`/api/commander/seat-preferences?player_id=${encodeURIComponent(pid)}`)
      .then((res) => (res.ok ? readJson(res) : null))
      .then((json) => {
        if (!active) return;
        const prefs = apiData(json)?.preferences || json?.data?.preferences || null;
        setSeatModalPrefs(prefs);
      })
      .catch(() => {
        if (active) setSeatModalPrefs(null);
      });
    return () => { active = false; };
  }, [seatModal?.id, seatModal?.player_id]);

  useEffect(() => {
    if (!seatModal) return;
    const row = waitlists.find(entry => entry.id === seatModal.id);
    const deadline = Date.parse(row?.call_expires_at || row?.hold_expires_at);
    if (!row || deadline <= nowMs) setSeatModal(null);
  }, [seatModal, waitlists, nowMs]);

  // Keyboard shortcuts: '/' Focus Search, 'Escape' Close Modals (reverting live settings preview)
  useEffect(() => {
    let pendingShortcutTimer = null;
    const cancelPendingShortcut = () => {
      if (pendingShortcutTimer !== null) {
        clearTimeout(pendingShortcutTimer);
        pendingShortcutTimer = null;
      }
    };
    const onKeyDown = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (priorityMove) return;
      if (e.key === 'Escape') {
        cancelPendingShortcut();
        if (addPlayerBusyRef.current || addGameRef.current) return;
        setSeatModal(null);
        addPrefillLookupCtrlRef.current?.abort();
        setAddPlayerPrefill({ name: '', phone: '' });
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
      if (accessDenied || modalOpen || e.target?.closest?.('[data-satin-dialog], [aria-modal="true"]')) return;
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      if (pendingShortcutTimer !== null) {
        cancelPendingShortcut();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || (typeof window !== 'undefined' && Date.now() <= Number(window.__commanderWedgeBurstUntil || 0))) return;
      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.shiftKey || (e.key.length === 1 && e.key !== e.key.toLowerCase())) {
        return;
      } else if (String(e.key || '').toLowerCase() === 'n') {
        e.preventDefault();
        pendingShortcutTimer = setTimeout(() => {
          pendingShortcutTimer = null;
          if (typeof window !== 'undefined' && Date.now() <= Number(window.__commanderWedgeBurstUntil || 0)) return;
          addPrefillLookupCtrlRef.current?.abort();
          setAddPlayerPrefill({ name: '', phone: '' });
          setAddDefaultSource('walk_in');
          setAddGameType('');
          setShowAddWalkIn(true);
        }, 90);
      } else if (String(e.key || '').toLowerCase() === 'c') {
        const queue = window.matchMedia('(max-width: 700px)').matches
          ? waitlistsRef.current.mobile : waitlistsRef.current.desktop;
        const nextWaiting = queue?.find((w) => w.status === 'waiting');
        if (nextWaiting && handleCallRef.current) {
          e.preventDefault();
          pendingShortcutTimer = setTimeout(() => {
            pendingShortcutTimer = null;
            if (typeof window !== 'undefined' && Date.now() <= Number(window.__commanderWedgeBurstUntil || 0)) return;
            handleCallRef.current?.(nextWaiting);
          }, 90);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelPendingShortcut();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [modalOpen, accessDenied, priorityMove]);

  // ── ACTION HANDLERS (All parse JSON BEFORE checking !res.ok) ─────
  const handleCall = async (entry) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (actionLock || actionLockRef.current) return;
    setDeskActionLock(entry.id);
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
      triggerTvSeatCallBroadcast(venueId, {
        player_name: entry.player_name,
        table_number: callPayload.entry?.called_table_number ?? entry.called_table_number ?? null,
        game_label: `${String(entry.game_type || '').toUpperCase()} ${entry.stakes || ''}`.trim(),
      });
      emitDeskEvent('waitlistPlayerCalled', entry.player_name, entry.game_type);
      await fetchData();
      broadcastChange('waitlist');
      emitDeskEvent('screenFlash', '#1054AE', 300);
    } catch (err) {
      console.warn('Call error:', err);
      showBanner('none', 'Seat Call Status Unconfirmed');
      await fetchData();
    } finally {
      setCallLoading(null);
      setDeskActionLock(null);
    }
  };
  handleCallRef.current = handleCall;

  const retryText = async (entry) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    const delivery = entry.call_delivery;
    if (actionLock || actionLockRef.current || !delivery?.retryable || !delivery.retry_key) return;
    setDeskActionLock(entry.id);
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
      setDeskActionLock(null);
    }
  };

  const handleHoldExtend = async (entry, extraMinutes = 5) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (actionLock || actionLockRef.current || !entry.call_expires_at) return;
    setDeskActionLock(entry.id);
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
      setDeskActionLock(null);
    }
  };

  const handleNoShow = async (entry) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (actionLock || actionLockRef.current) return;
    setDeskActionLock(entry.id);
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
      setDeskActionLock(null);
    }
  };

  const handleUndoNoShow = async (entry) => {
    if (!entry?.id || actionLock || actionLockRef.current) return;
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    setDeskActionLock(entry.id);
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'waiting', expected_status: 'passed' })
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success) {
        setSmsStatus(null);
        setToast({ type: 'success', text: `${titleCase(entry.player_name)} Restored To Waitlist` });
        await fetchData();
        broadcastChange('waitlist');
      } else {
        showBanner('none', extractApiError(json, 'Could Not Restore Player'));
        await fetchData();
      }
    } catch (err) {
      console.warn('Undo no-show error:', err);
      showBanner('none', 'Restore Unconfirmed. Refresh The Waitlist.');
      await fetchData();
    } finally {
      setDeskActionLock(null);
    }
  };

  function otherSpots(entry) {
    return activeWaitlist.filter(row => row.id !== entry.id && isSamePlayer(row, entry));
  }

  function openSeatPicker(entry) {
    setSeatIssue(null);
    setRemoveOtherIds(otherSpots(entry).map(row => row.id));
    setSeatModal(entry);
  }

  const handleSeat = async (entry, tableObj, seatNumber, { moveExisting = false } = {}) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (actionLock || actionLockRef.current) return;
    const tableNumber = typeof tableObj === 'object' ? tableObj.table_number : tableObj;
    const tableId = typeof tableObj === 'object' ? tableObj.id : undefined;
    setDeskActionLock(entry.id);
    try {
      const res = await commanderFetch('/api/commander/waitlist/seat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-idempotency-key': genIdempotencyKey() },
        body: JSON.stringify({
          waitlist_id: entry.id,
          table_number: tableNumber,
          table_id: tableId,
          seat_number: seatNumber,
          // An older server should retain every spot if it cannot apply the selection.
          clear_other_lists: false,
          remove_other_ids: removeOtherIds,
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
        const taken = res.status === 409 && json?.error?.code === 'SEAT_TAKEN';
        const message = taken ? `Table ${tableNumber} Seat ${seatNumber} Is Taken. Choose Another Open Seat.`
          : extractApiError(json, `Seat Assignment Failed (${res.status})`);
        setSeatIssue({ message, tableNumber, seatNumber: taken ? seatNumber : null, tableSnapshot: tables });
        showBanner('none', message);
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
      emitDeskEvent('waitlistPlayerSeated', entry.player_name, tableNumber, seatNumber);
      emitDeskEvent('celebration', 'confetti');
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
      const message = 'Seat Assignment Unconfirmed. Check The Refreshed Table.';
      setSeatIssue({ message });
      showBanner('none', message);
      await fetchData();
    } finally {
      setDeskActionLock(null);
    }
  };

  const handlePass = async (entry) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (actionLock || actionLockRef.current) return;
    setDeskActionLock(entry.id);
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
      setDeskActionLock(null);
    }
  };

  const handleRemove = async (entry) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (actionLock || actionLockRef.current) return;
    setDeskActionLock(entry.id);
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
      emitDeskEvent('screenShake', 'light');
      const { pushUndoAction } = await import('../../../src/lib/commander/undoBus');
      pushUndoAction({
        label: `Removed ${titleCase(entry.player_name)} From ${String(entry.game_type || 'Waitlist').toUpperCase()} ${entry.stakes || ''}`.trim(),
        detail: 'Tap Undo Within 15s To Restore To Waitlist',
        onUndo: async () => {
          if (!club.current()) { setToast({ type: 'error', text: CLUB_CHANGED }); return false; }
          // The remove is a soft remove, so Undo puts the SAME row back:
          // original join time and place in line, not a new entry at the back.
          const { resilientWrite } = await import(/* webpackChunkName: "write" */ '../../../src/lib/commander/resilientWrite');
          const restore = await resilientWrite(
            `/api/commander/waitlist/${entry.id}`,
            { method: 'PATCH', body: { status: 'waiting', expected_status: 'removed' } },
            { actionType: 'waitlist_update', label: `Restore ${entry.player_name}` }
          );
          if (restore.queuedOffline) {
            setToast({ type: 'info', text: 'Restore Queued For Reconnection' });
            return false;
          }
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
      setDeskActionLock(null);
    }
  };

  const handleCheckIn = async (entry) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (actionLock || actionLockRef.current) return;
    setDeskActionLock(entry.id);
    try {
      // Saved on this device when the internet is down, and sent with the time
      // the player really arrived: sending it twice sets the same time.
      const { resilientWrite } = await import(/* webpackChunkName: "write" */ '../../../src/lib/commander/resilientWrite');
      const result = await resilientWrite(`/api/commander/waitlist/${entry.id}`, {
        method: 'PATCH',
        body: { checked_in_at: new Date().toISOString() },
      }, { actionType: 'waitlist_checkin', label: `Arrived: ${titleCase(entry.player_name)}`, recordConflict: false });
      if (result.queuedOffline) {
        showBanner('sent', `Offline: ${titleCase(entry.player_name)} Arrival Saved, Will Sync When Reconnected`);
      } else if (!result.ok || !result.data?.success) {
        showBanner('none', `Check-In Failed: ${result.error || 'Please Try Again'}`);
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
      setDeskActionLock(null);
    }
  };

  // Up/Down Priority Reorder within the same sort tier of a game column
  const sameSortTier = (a, b) =>
    Boolean(a && b) &&
    (a.status === 'called') === (b.status === 'called') &&
    (resolveEntrySource(a) === 'table_change') === (resolveEntrySource(b) === 'table_change');

  const handleReorder = (entry, direction, entries) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (actionLockRef.current || !entry?.id || entry.status !== 'waiting') return;
    const key = waitlistGameKey(entry.game_type, entry.stakes);
    const expected = entries.filter(row => sameSortTier(entry, row) &&
      waitlistGameKey(row.game_type, row.stakes) === key).map(row => row.id);
    const index = expected.indexOf(entry.id);
    if (index < 0 || !expected[index + (direction === 'up' ? -1 : 1)]) return;
    setPriorityMove({ entry, direction, expected });
  };

  const handleAddWalkIn = async (playerData, attempts) => {
    if (!club.current()) return attempts.map(({ label, id }) => ({ label, id, status: 'Failed', error: CLUB_CHANGED }));
    const { resilientWrite } = await import(/* webpackChunkName: "write" */ '../../../src/lib/commander/resilientWrite');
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
      emitDeskEvent('waitlistPlayerAdded', playerData.player_name, added.map(r => r.label).join(', '));
      await fetchData();
      broadcastChange('waitlist');
    }
    if (results.length === 1 && results[0].status === 'Added' && !playerData.partial) {
      showBanner('sent', `${titleCase(playerData.player_name)} Added To ${results[0].label}`);
      addPrefillLookupCtrlRef.current?.abort();
      setAddPlayerPrefill({ name: '', phone: '' });
      setShowAddWalkIn(false);
    }
    return results;
  };

  const saveInterestGames = gameTypes => saveCustomization({ ...custom, gameTypes }, { gameTypes });

  // ── RENAME GAME (P0-6: updates BOTH waitlist rows AND custom.gameTypes, surfacing any PATCH failure) ──
  const handleRenameGame = async () => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (!editGame || renameGameRef.current) return;
    const { renamePlan } = await gameTools();
    const plan = renamePlan(editGame.oldLabel, editGame.gameType, editGame.stakes, allGames.map(([label]) => ({ label })));
    if (plan.action === 'invalid') return;
    if (plan.action === 'none') return setEditGame(null);
    // The new name is already another column: that is joining two lists, which is Merge Game.
    if (plan.action === 'merge') return openMergeGame(editGame.oldLabel, 'merge', plan.label);

    // One transaction renames the game everywhere: tables in play, their waiting players and the board.
    // Renaming only the waiting players is what split a list from its own table (Club JAQK, 2026-12-22).
    renameGameRef.current = true;
    try {
      const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
      const response = await commanderFetch('/api/commander/waitlist/rename-game', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, ...plan.body, staff_pin: editGame.pin || '',
          request_id: floorOperationKey(venueId, 'waitlist-rename', plan.body) }),
      });
      const json = await readJson(response);
      if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
      if (!response.ok || !json?.success) {
        setToast({ type: 'error', text: extractApiError(json, 'Could Not Rename The Game. Please Try Again.') });
        setEditGame(current => current && { ...current, pin: '' });
        return;
      }
      finishFloorOperation(venueId, 'waitlist-rename');
      const result = apiData(json);
      if (Array.isArray(result.game_types)) setCustom(prev => ({ ...prev, gameTypes: result.game_types }));
      setEditGame(null);
      ['waitlist', 'tables', 'games', 'settings'].forEach(broadcastChange);
      await fetchData();
      showBanner('sent', `Renamed ${editGame.oldLabel.replace('::', ' ')} To ${String(result.label || plan.label).replace('::', ' ')}`);
    } catch (err) {
      console.warn('Rename game error:', err);
      setToast({ type: 'error', text: 'Action Failed: Rename Game. Please Try Again.' });
    } finally {
      renameGameRef.current = false;
    }
  };

  // ── ADD GAME (P0-6: opens commander_games on existing table if table already exists) ──
  const handleAddGame = async (staffPin, requestId) => {
    if (addGameRef.current) return;
    const gt = newGameType.trim().toUpperCase();
    const st = newGameStakes.trim();
    const tn = newGameTable.trim();
    if (!gt || !st) return;
    if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
    const number = tn ? Number(tn) : null;
    if (tn && (!Number.isSafeInteger(number) || number < 1)) {
      return setToast({ type: 'error', text: 'Enter A Positive Whole Table Number' });
    }
    addGameRef.current = true;
    try {
      const response = await commanderFetch('/api/commander/waitlist/open-game', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, game_type: gt, stakes: st, table_number: number,
          staff_pin: staffPin, request_id: requestId }),
      });
      const json = await readJson(response);
      if (!club.current()) return setToast({ type: 'error', text: CLUB_CHANGED });
      const result = apiData(json);
      if (!response.ok || !json?.success || !Array.isArray(result.game_types)) {
        return setToast({ type: 'error', text: extractApiError(json, 'Could Not Confirm Opening The Waitlist Game') });
      }
      setCustom(previous => ({ ...previous, gameTypes: result.game_types }));
      setNewGameType('');
      setNewGameStakes('');
      setNewGameTable('');
      setShowAddGame(false);
      const displayLabel = gt + ' ' + st;
      showBanner('sent', result.already_open ? displayLabel + ' Is Already Open' :
        tn ? displayLabel + ' Started At Table ' + tn : displayLabel + ' Added To Board');
      broadcastChange('waitlist');
      broadcastChange('settings');
      if (tn) broadcastChange('tables');
      await fetchData();
    } catch {
      setToast({ type: 'error', text: 'Could Not Confirm Opening The Waitlist Game' });
    } finally {
      addGameRef.current = false;
    }
  };

  const handleRemoveGame = (label) => {
    if (removeGameRef.current) return;
    const { gameType, stakes } = parseGameLabel(label);
    const matching = game => choiceKey(gameLabelFromParts(game.game_type, game.stakes)) === choiceKey(label);
    const running = cashGames.some(game => game.status === 'running' && matching(game) &&
      (!game.table_id || cashProjection.tables.some(table => table.id === game.table_id)));
    setEditGame(null);
    setCloseGame({ label, gameType, stakes, running });
  };

  const submitCloseGame = async (pin) => {
    if (removeGameRef.current) return;
    if (!club.current()) throw new Error(CLUB_CHANGED);
    removeGameRef.current = true;
    try {
      const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
      const key = floorOperationKey(venueId, 'waitlist-close', [closeGame.gameType, closeGame.stakes]);
      const response = await commanderFetch('/api/commander/waitlist/close-game', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, game_type: closeGame.gameType, stakes: closeGame.stakes,
          staff_pin: pin, request_id: key }),
      });
      const json = await readJson(response);
      if (!response.ok || !json?.success) {
        if (json?.error?.code === 'GAME_IN_PLAY') {
          setCloseGame(current => current && { ...current, running: true });
          return;
        }
        throw new Error(extractApiError(json, 'Could Not Close Game. Please Try Again.'));
      }
      finishFloorOperation(venueId, 'waitlist-close');
      const result = apiData(json);
      if (Array.isArray(result.game_types)) setCustom(prev => ({ ...prev, gameTypes: result.game_types }));
      setCloseGame(null);
      broadcastChange('waitlist');
      broadcastChange('tables');
      await fetchData();
      showBanner('sent', 'Game Closed');
    } finally {
      removeGameRef.current = false;
    }
  };

  // ── MERGE TWO COLUMNS THAT ARE ONE GAME / NAME THE MAIN TABLE (feeders follow) ──
  const openMergeGame = (label, mode = 'merge', into = null) => {
    setTableView(null);
    setEditGame(null);
    setCloseGame(null);
    setMergeGame({ label, mode, into });
  };
  // Lists split from their own running game, for the card's "Same Game? Merge" key. The desk works without it.
  const loadSplitLists = useCallback(async () => {
    if (!venueId) return;
    try {
      const json = await readJson(await commanderFetch(`/api/commander/waitlist/split-lists?venue_id=${venueId}`));
      setSplitLists(Array.isArray(apiData(json)?.splits) ? apiData(json).splits : []);
    } catch { /* The prompt from the names alone still shows. */ }
  }, [venueId]);
  useEffect(() => { loadSplitLists(); }, [loadSplitLists]);
  const submitUndoMerge = async pin => {
    if (!club.current()) throw new Error(CLUB_CHANGED);
    const intent = { merge_request_id: lastMerge.request_id };
    const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
    const response = await commanderFetch('/api/commander/waitlist/undo-merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venue_id: venueId, ...intent, staff_pin: pin, request_id: floorOperationKey(venueId, 'waitlist-undo-merge', intent) }),
    });
    const json = await readJson(response);
    if (!club.current()) throw new Error(CLUB_CHANGED);
    if (!response.ok || !json?.success) throw new Error(extractApiError(json, 'Could Not Undo The Merge. Please Try Again.'));
    finishFloorOperation(venueId, 'waitlist-undo-merge');
    const result = apiData(json);
    if (Array.isArray(result.game_types)) setCustom(prev => ({ ...prev, gameTypes: result.game_types }));
    setLastMerge(null);
    ['waitlist', 'tables', 'games', 'settings'].forEach(broadcastChange);
    await fetchData();
    loadSplitLists();
    showBanner('sent', 'Merge Undone');
  };
  const submitMergeGame = async ({ into, mainTable, pin }) => {
    if (!club.current()) throw new Error(CLUB_CHANGED);
    const merging = mergeGame.mode === 'merge';
    const from = parseGameLabel(mergeGame.label);
    const target = merging ? parseGameLabel(into.label) : null;
    const intent = merging ? { from_game_type: from.gameType, from_stakes: from.stakes, into_game_type: target.gameType, into_stakes: target.stakes, main_table: mainTable }
      : { game_type: from.gameType, stakes: from.stakes, main_table: mainTable };
    const action = merging ? 'waitlist-merge' : 'waitlist-main';
    const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
    const response = await commanderFetch(`/api/commander/waitlist/${merging ? 'merge-game' : 'main-game'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venue_id: venueId, ...intent, staff_pin: pin, request_id: floorOperationKey(venueId, action, intent) }),
    });
    const json = await readJson(response);
    if (!club.current()) throw new Error(CLUB_CHANGED);
    if (!response.ok || !json?.success) throw new Error(extractApiError(json, merging ? 'Could Not Merge The Games. Please Try Again.' : 'Could Not Save The Main Game. Please Try Again.'));
    finishFloorOperation(venueId, action);
    const result = apiData(json);
    if (Array.isArray(result.game_types)) setCustom(prev => ({ ...prev, gameTypes: result.game_types }));
    setMergeGame(null);
    if (merging) {
      const shown = label => String(gameTitles.get(label) || label || '').replace('::', ' ').trim();
      setLastMerge(result.request_id && result.undo_until ? { request_id: result.request_id, undo_until: result.undo_until,
        kept: shown(result.label || into.label), merged: shown(result.merged_label || mergeGame.label) } : null);
    }
    ['waitlist', 'tables', 'games', 'settings'].forEach(broadcastChange);
    await fetchData();
    loadSplitLists();
    showBanner('sent', merging ? `Merged Into ${String(gameTitles.get(result.label) || result.label || into.label).replace('::', ' ')}`
      : result.main_table != null ? `T${result.main_table} Is The Main Game` : 'Main Game Cleared');
  };

  // ── SPLIT ONE TABLE OUT AS ITS OWN GAME (the reverse of a merge) ──
  const submitSplitTable = async ({ table, gameType, stakes, pin }) => {
    if (!club.current()) throw new Error(CLUB_CHANGED);
    const { splitBody } = await gameTools();
    const intent = splitBody({ table, gameType, stakes });
    const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
    const response = await commanderFetch('/api/commander/waitlist/split-table', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venue_id: venueId, ...intent, staff_pin: pin, request_id: floorOperationKey(venueId, 'waitlist-split', intent) }),
    });
    const json = await readJson(response);
    if (!club.current()) throw new Error(CLUB_CHANGED);
    if (!response.ok || !json?.success) throw new Error(extractApiError(json, 'Could Not Split The Table. Please Try Again.'));
    finishFloorOperation(venueId, 'waitlist-split');
    const result = apiData(json);
    if (Array.isArray(result.game_types)) setCustom(prev => ({ ...prev, gameTypes: result.game_types }));
    setSplitGame(null);
    ['waitlist', 'tables', 'games', 'settings'].forEach(broadcastChange);
    await fetchData();
    showBanner('sent', `T${result.table_number} Is Now ${String(result.label).replace('::', ' ')}`);
  };

  // ── BREAK A SHORT FEEDER INTO THE GAME IT FEEDS, LONGEST SEATED FIRST ──
  const postFeederBreak = async body => {
    const { feederBreakPath } = await gameTools();
    const response = await commanderFetch(feederBreakPath(breakFeeder.feederGameId), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = await readJson(response);
    if (!response.ok || !json?.success) throw new Error(extractApiError(json, 'Could Not Break The Table. Please Try Again.'));
    return apiData(json);
  };
  const previewFeederBreak = async () => {
    const { feederBreakPreviewBody } = await gameTools();
    return postFeederBreak(feederBreakPreviewBody());
  };
  const submitFeederBreak = async ({ expected }) => {
    if (!club.current()) throw new Error(CLUB_CHANGED);
    const { feederBreakConfirmBody } = await gameTools();
    const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
    const result = await postFeederBreak(feederBreakConfirmBody(expected, floorOperationKey(venueId, 'waitlist-break-feeder', { game: breakFeeder.feederGameId, expected })));
    finishFloorOperation(venueId, 'waitlist-break-feeder');
    setBreakFeeder(null);
    ['waitlist', 'tables', 'games'].forEach(broadcastChange);
    await fetchData();
    showBanner('sent', `Table Broken: ${result.moved} Moved, ${result.listed} On The Waitlist`);
  };

  // ── TABLE VIEW: MOVE ANY SEATED PLAYER TO AN OPEN SEAT AT ANOTHER TABLE OF THE GAME (supervisor signed) ──
  const submitSeatMove = async ({ source, seat, target, targetSeat, pin }) => {
    if (!club.current()) throw new Error(CLUB_CHANGED);
    const intent = moveSeatIntent(source, seat, target, targetSeat);
    const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
    const response = await commanderFetch('/api/commander/waitlist/move-seat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venue_id: venueId, ...intent, staff_pin: pin, request_id: floorOperationKey(venueId, 'waitlist-move-seat', intent) }),
    });
    const json = await readJson(response);
    if (!club.current()) throw new Error(CLUB_CHANGED);
    if (!response.ok || !json?.success) {
      // A refused move means the room changed under the view: show it as it is now.
      fetchData();
      throw new Error(extractApiError(json, 'Could Not Move The Player. Please Try Again.'));
    }
    finishFloorOperation(venueId, 'waitlist-move-seat');
    ['tables', 'games'].forEach(broadcastChange);
    await fetchData();
    showBanner('sent', `${titleCase(seat.player_name || 'Player')} Moved To T${target.table_number} Seat ${targetSeat}`);
  };

  // ── MOVE MUST-MOVE PLAYER FROM DESK ──
  const handleMoveMustMove = async (mmGame, targetGame, seat, toSeat) => {
    if (!club.current()) return showBanner('none', CLUB_CHANGED);
    if (moveLoading || moveLoadingRef.current || !mmGame || !targetGame) return;
    const player = seat || mmGame.seats?.[0];
    const targetSeat = (toSeat != null && targetGame.open_seats?.includes(toSeat)) ? toSeat : targetGame.open_seats?.[0];
    if (!player || !targetSeat) {
      showBanner('none', 'Refresh The Tables And Review The Player And Open Seat.');
      return;
    }
    const intent = { must_move_game_id: mmGame.id, target_game_id: targetGame.id, seat_id: player.id, target_seat_number: targetSeat,
      expected: { seated_at: player.seated_at || null, player_id: player.player_id || null, player_name: player.player_name || null } };
    moveLoadingRef.current = mmGame.id;
    setMoveLoading(mmGame.id);
    try {
      const { floorOperationKey, finishFloorOperation } = await import('../../../src/lib/commander/floorOperationKey');
      const requestId = floorOperationKey(venueId, 'move', intent);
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
      moveLoadingRef.current = null;
      setMoveLoading(null);
    }
  };

  // ── FILTER & GROUP WITH NORMALIZED STAKES ───────────────────────
  const cashProjection = useMemo(()=>cashWaitlistProjection({tables,games:cashGames,waitlist:waitlists,gameTypes:custom.gameTypes}),[tables,cashGames,waitlists,custom.gameTypes]);
  const activeWaitlist = useMemo(() => cashProjection.waitlist.filter(w => {
    if (!w || !['waiting', 'called'].includes(w.status)) return false;
    const expiresAt = Date.parse(w.status === 'called' ? w.call_expires_at : w.hold_expires_at);
    return !Number.isFinite(expiresAt) || expiresAt > nowMs;
  }), [cashProjection.waitlist, nowMs]);

  // Dedicated Table Change queue entries (FIFO sorted)
  const tableChangeEntries = activeWaitlist
    .filter(w => resolveEntrySource(w) === 'table_change')
    .sort((a, b) => {
      const posA = a.position ?? 9999;
      const posB = b.position ?? 9999;
      if (posA !== posB) return posA - posB;
      return new Date(a.created_at) - new Date(b.created_at) || String(a.id).localeCompare(String(b.id));
    });

  const searchLower = searchQuery.trim().toLowerCase();
  const searchDigits = /^[\d\s()+.-]+$/.test(searchLower) ? searchLower.replace(/\D/g, '') : '';
  const matchesFilter = w => {
    const src = resolveEntrySource(w);
    if (!searchLower && sourceFilter !== 'all' && src !== sourceFilter) return false;
    if (searchLower) {
      const nameMatch = String(w.player_name || '').toLowerCase().includes(searchLower);
      const phone = String(w.player_phone || '');
      const phoneMatch = phone.includes(searchLower) || (searchDigits && phone.replace(/\D/g, '').includes(searchDigits));
      const noteMatch = cleanDisplayNotes(w.notes).toLowerCase().includes(searchLower);
      if (!nameMatch && !phoneMatch && !noteMatch) return false;
    }
    return true;
  };

  // Canonicalize column keys by normalized (game_type + stakes) so "$1/$3" and "1/3" merge cleanly!
  const { canonicalLabelByNormKey, waitlistByGame } = useMemo(() => {
    const canonicalLabelByNormKey = {};
    const waitlistByGame = {};
    const ensureColumn = (rawLabel) => {
      const { gameType: gt, stakes: st } = parseGameLabel(rawLabel);
      if (!gt) return null;
      const normKey = waitlistGameKey(gt, st);
      if (!canonicalLabelByNormKey[normKey]) {
        canonicalLabelByNormKey[normKey] = gameLabelFromParts(gt, st);
      }
      const label = canonicalLabelByNormKey[normKey];
      if (!waitlistByGame[label]) waitlistByGame[label] = [];
      return label;
    };

    if (Array.isArray(custom.gameTypes)) {
      cashProjection.gameTypes.forEach(label => ensureColumn(label));
    }
    cashProjection.tables.forEach(t => {
      if (!t || t.is_active === false || t.status === 'maintenance') return;
      const games = Array.isArray(t.commander_games) ? t.commander_games : [];
      const activeGame = games.find(g => g && g.status !== 'closed') || games[0];
      const gameType = (t.game_type || t.current_game_type || activeGame?.game_type || '').toUpperCase();
      const stakes = (t.stakes || t.current_stakes || activeGame?.stakes || '').trim();
      if (!gameType) return;
      ensureColumn(gameLabelFromParts(gameType, stakes));
    });
    activeWaitlist.forEach(w => {
      const gt = (w.game_type || 'NLH').toUpperCase();
      const st = (w.stakes || '').trim();
      const label = ensureColumn(gameLabelFromParts(gt, st));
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
        return new Date(a.created_at) - new Date(b.created_at) || String(a.id).localeCompare(String(b.id));
      });
    });
    return { canonicalLabelByNormKey, waitlistByGame };
  }, [activeWaitlist, custom.gameTypes, cashProjection]);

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

  const allLiveGames = liveGames(mustMoveData);
  const openByTable = openSeatsByTable(allLiveGames);

  const getTableNums = (gameLabel) => {
    const { gameType, stakes: rawStakes } = parseGameLabel(gameLabel);
    const gameKey = waitlistGameKey(gameType, rawStakes);
    return cashProjection.tables
      .filter(t => {
        if (!t || t.is_active === false || t.status === 'maintenance') return false;
        const games = Array.isArray(t.commander_games) ? t.commander_games : [];
        const activeGame = games.find(g => g && g.status !== 'closed') || games[0];
        const tGame = (t.game_type || t.current_game_type || activeGame?.game_type || '').toUpperCase();
        const tStakes = normStakes(t.stakes || t.current_stakes || activeGame?.stakes || '');
        return waitlistGameKey(tGame, tStakes) === gameKey;
      })
      .map(t => t.table_number)
      .sort((a, b) => a - b);
  };

  const breakTables = cashProjection.tables
    .filter(t => t && (t.status === 'break' || t.status === 'dealer_break'))
    .map(t => t.table_number)
    .sort((a, b) => a - b);

  const activeTables = cashProjection.tables.filter(t => t && t.is_active !== false && t.status !== 'maintenance');
  const totalWaiting = activeWaitlist.filter(w => w.status === 'waiting').length;
  const totalCalled = activeWaitlist.filter(w => w.status === 'called').length;

  const filtering = Boolean(searchLower || sourceFilter !== 'all');
  const allGames = Object.entries(waitlistByGame);
  const gameEntries = filtering
    ? allGames.map(([label, entries]) => [label, entries.filter(matchesFilter)]).filter(([, entries]) => entries.length)
    : allGames;
  // The room's own name for each game ("PLO 2/5/10"), not its catalog code and blind pair ("PLO2510 2/5").
  const gameTitles = gameChoiceTitles(allGames.map(([label]) => label), venueGameTypes);
  const deskColumn = label => ({ label, title: gameTitles.get(label), tables: getTableNums(label),
    waiting: (waitlistByGame[label] || []).filter(entry => entry.status === 'waiting').length });
  const deskColumns = allGames.map(([label]) => deskColumn(label));
  const mobileGame = gameEntries.some(([label]) => label === selectedGame) ? selectedGame : gameEntries[0]?.[0];
  waitlistsRef.current = {
    desktop: gameEntries.flatMap(([, entries]) => entries),
    mobile: searchLower ? gameEntries.flatMap(([, entries]) => entries) : gameEntries.find(([label]) => label === mobileGame)?.[1] || [],
  };
  const openAddPlayer = (label = '', source = 'walk_in') => {
    addPrefillLookupCtrlRef.current?.abort();
    setAddPlayerPrefill({ name: '', phone: '' });
    setAddGameType(label);
    setAddDefaultSource(source);
    setShowAddWalkIn(true);
  };
  const c = custom;
  const accentText = legibleText(c.accentColor);
  const headerGradient = `linear-gradient(180deg, ${lighten(c.headerColor, 18)} 0%, ${c.headerColor} 12%, ${c.headerColor} 88%, ${darken(c.headerColor, 22)} 100%)`;
  const headerBorderBottom = `2px solid ${darken(c.headerColor, 30)}`;

  if (loading) {
    return (
      <main style={{ minHeight: '100vh', background: '#040D18', padding: '16px' }}>
        <div style={{ maxWidth: 900, margin: '0 auto' }}>
          <div style={{ background: '#132A42', height: 24, width: 200, borderRadius: 6, marginBottom: 16 }} />
          <SkeletonDark variant="stat-cards" count={3} />
          <div style={{ marginTop: 16 }}>
            <SkeletonDark variant="waitlist" rows={8} />
          </div>
        </div>
      </main>
    );
  }

  if (accessDenied) {
    return (
      <main>
        <section role="alert" className="cmd-sd-panel" style={{ padding: 16 }}>
          <p>Staff Waitlist Access Required</p>
          <button type="button" onClick={() => fetchData()}>Retry</button>
        </section>
      </main>
    );
  }

  return (
    <>
      <SEOHead title="The Board - Poker Waiting List" noindex={true} />
      <div className="wl-desk"
        style={{ minHeight: '100vh', background: c.bgColor, color: c.textColor, fontFamily: "var(--font-inter), 'Segoe UI', sans-serif", display: 'flex', flexDirection: 'column' }}>

        <HostAlertsBar venueId={venueId} />
        {Array.isArray(mustMoveData?.move_alerts) && mustMoveData.move_alerts.length > 0 && (
          <FeederMoveAlerts alerts={mustMoveData.move_alerts} textEnabled={feederTextOn} busyKey={moveLoading}
            onReview={alert => {
              const chain = mmGroups.flatMap(group => group.chain || []);
              handleMoveMustMove(chain.find(game => String(game.id) === String(alert.must_move_game_id)),
                chain.find(game => String(game.id) === String(alert.target_game_id)), alert.seat, alert.suggested_seat);
            }} />
        )}
        {/* ═══ TOP BAR ═══ */}
        <PageHelp
          title="Waitlist Desk"
          summary="The Podium Screen. Add A Player To A Game's List, Call The Next Player When A Seat Opens, And Tap An Open Seat To Seat Them. The Wait Shown To Players Comes From How Fast Seats Have Been Opening In This Room. A Mistaken Seat Or Removal Can Be Undone For A Few Seconds."
        />
        <div className="wl-topbar" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '4px 12px', padding: '8px 16px', borderBottom: `2px solid ${c.borderColor}44`, background: c.cardBgColor }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '0 1 auto', minWidth: 0 }}>
            {c.logoUrl && <img src={c.logoUrl} alt="Club Logo" style={{ height: '56px', width: 'auto', borderRadius: '6px', objectFit: 'contain' }} loading="lazy" />}
            <span style={{ fontSize: '20px', fontWeight: 700, color: accentText, letterSpacing: '0.5px', textTransform: 'uppercase', maxWidth: '100%', overflowWrap: 'anywhere', lineHeight: 1.2 }}>
              {venueName || 'Poker Room'}
            </span>
          </div>
          <span className="wl-sync" role="status">
            {(!online || loadError || stale || sync.status !== 'live') && (
              <>{!online ? 'Offline' : loadError || stale ? 'Updates Paused' : 'Reconnecting'} · </>
            )}
            {publicAccess === 'join' ? 'Players Can Join Online' : publicAccess === 'view' ? 'Players Can View Online' : 'Join At Desk'}
          </span>
          <span className="wl-summary">{totalWaiting} Waiting · {totalCalled} Called · {allGames.length} Games</span>
        </div>

        <div className="wl-toolbar" role="group" aria-label="Waitlist Controls">
          <label className="wl-search">
            <Search size={16} aria-hidden="true" />
            <input ref={searchInputRef} type="search" aria-label="Search Waitlist Players"
              placeholder="Search Name Or Phone" value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </label>
          <button className="wl-primary" type="button" onClick={() => setShowAddGame(true)}>Add Game <Plus size={16} aria-hidden="true" /></button>
          <button className="wl-primary" type="button" onClick={() => openAddPlayer()}>Add Player <Plus size={16} aria-hidden="true" /></button>
          <button className="wl-primary" type="button" onClick={() => setShowTableChanges(true)}>Table Change <Plus size={16} aria-hidden="true" /></button>
          <button type="button" aria-expanded={showMore} aria-controls="wl-tools" onClick={() => setShowMore(v => !v)}>More</button>
        </div>
        {showMore && (
          <div id="wl-tools" className="wl-tools">
            {[
              ['Launch Interest List Table', () => setShowLaunchInterest(v => !v)],
              ['Floor PA Announcer', () => setShowFloorPa(v => !v)],
              ['No-Show Cascade Pager', () => handleRunCascadePager()],
              ['Demand', () => setShowDemandAdvisor(v => !v)],
              ['Rules', () => setShowRuleTagsDrawer(true)],
              ['History', () => setShowHistory(true)],
              ['Fairness Audit', () => setShowFairnessAudit(true)],
              ['Announcements & Audio', () => setShowAudio(v => !v)],
              ['Outbox & Print Bridge', () => setShowOutboxBridge(v => !v)],
              ['Desk Settings', () => { initialCustomRef.current = custom; setShowSettings(true); }],
            ].map(([label, open]) => (
              <button type="button" key={label} onClick={() => { setShowMore(false); open(); }}>{label}</button>
            ))}
          </div>
        )}
        <main className="wl-main" style={{ flex: 1, minWidth: 0 }}>
        {showFloorPa && (
          <div data-testid="waitlist-desk-floor-pa" style={{ padding: '10px 16px', background: '#040D18', borderBottom: `1px solid ${c.borderColor}33` }}>
            <FloorPaController />
          </div>
        )}
        {showLaunchInterest && (
          <SatinDialog
            id="waitlist-desk-launch-interest"
            open={showLaunchInterest}
            onDismiss={() => {
              if (!launchInterestBusy) setShowLaunchInterest(false);
            }}
            disableEscape={launchInterestBusy}
            label="Launch Interest List Table"
            sheetClassName="w-full max-w-lg p-5 space-y-3"
          >
            <section
              aria-label="Launch Interest List Table"
              data-testid="desk-launch-interest-panel"
              style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}
            >
              <strong style={{ fontSize: '14px', color: '#F2F7FF', width: '100%' }}>Launch Interest List Table</strong>
              <select
                aria-label="Interest List Game"
                value={launchInterestLabel || allGames[0]?.[0] || ''}
                onChange={(e) => setLaunchInterestLabel(e.target.value)}
                style={{ minHeight: '44px', padding: '0 10px', borderRadius: '8px', background: '#040D18', color: '#F2F7FF', border: '1px solid #445E77', flex: '1 1 180px' }}
              >
                {allGames.length === 0 && <option value="">No Interest Lists Yet</option>}
                {allGames.map(([label, list]) => (
                  <option key={label} value={label}>
                    {(gameTitles.get(label) || label).replace('::', ' ').trim()} ({list.length})
                  </option>
                ))}
              </select>
              <select
                aria-label="Assign Open Table"
                value={launchInterestTableNum}
                onChange={(e) => setLaunchInterestTableNum(e.target.value)}
                style={{ minHeight: '44px', padding: '0 10px', borderRadius: '8px', background: '#040D18', color: '#F2F7FF', border: '1px solid #445E77', flex: '1 1 160px' }}
              >
                <option value="">Auto / Unassigned Table</option>
                {tables
                  .filter((t) => t && t.status === 'available' && t.mode !== 'tournament')
                  .map((t) => (
                    <option key={t.id || t.table_number} value={String(t.table_number)}>
                      Table {t.table_number}
                    </option>
                  ))}
              </select>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#BDD0E2' }}>
                Min Players
                <input
                  type="number"
                  min={2}
                  max={20}
                  value={launchInterestMinPlayers}
                  onChange={(e) => setLaunchInterestMinPlayers(Number(e.target.value) || 6)}
                  style={{ width: '64px', minHeight: '44px', padding: '0 8px', borderRadius: '8px', background: '#040D18', color: '#F2F7FF', border: '1px solid #445E77' }}
                />
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', width: '100%', paddingTop: '4px' }}>
                <button
                  type="button"
                  className="cmd-btn-primary"
                  onClick={() => setShowLaunchInterest(false)}
                  disabled={launchInterestBusy}
                  style={{ minHeight: '44px', padding: '0 12px', borderRadius: '8px', cursor: 'pointer' }}
                >
                  Close
                </button>
                <button
                  type="button"
                  className="cmd-btn-primary"
                  data-testid="desk-confirm-launch-interest-btn"
                  disabled={launchInterestBusy || allGames.length === 0}
                  onClick={() => handleLaunchInterestList(launchInterestLabel || allGames[0]?.[0] || '')}
                  style={{ minHeight: '44px', padding: '0 14px', borderRadius: '8px', fontWeight: 700, cursor: 'pointer' }}
                >
                  {launchInterestBusy ? 'Launching...' : '1-Tap Launch & Call Top 9'}
                </button>
              </div>
            </section>
          </SatinDialog>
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

        {showOutboxBridge && venueId && (
          <div style={{ padding: '10px 16px', background: '#040D18', borderBottom: `1px solid ${c.borderColor}33` }}>
            <OfflineOutboxAndPrintBridgePanel venueId={venueId} compact />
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
        {venueId && (
          <OfflineDeskOutboxBanner
            venueId={venueId}
            surface="desk"
            onNotify={setToast}
            onReplayed={() => fetchData()}
          />
        )}

        {/* ═══ LOAD ERROR & SMS / ACTION STATUS BANNERS (Lazy-Loaded) ═══ */}
        {(loadError || smsStatus) && (
          <WaitlistDeskBanners
            loadError={loadError}
            smsStatus={smsStatus}
            custom={c}
            actionLock={actionLock}
            onRetry={() => fetchData()}
            onUndoNoShow={handleUndoNoShow}
          />
        )}

        {lastMerge && <UndoMergeBar merge={lastMerge} nowMs={nowMs} onUndo={submitUndoMerge} onDismiss={() => setLastMerge(null)} />}

        {/* ═══ BRAVO GRID (with overflowX: auto) ═══ */}
        {gameEntries.length === 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '40px 16px' }}>
            <Users size={40} color={`${c.textColor}33`} />
            <p style={{ color: `${c.textColor}88`, marginTop: '12px', fontSize: '16px', fontWeight: 600 }}>
              {loadError ? 'Game List Unavailable' : filtering ? 'No Players Match This Filter' : 'No Games Yet'}
            </p>
          </div>
        ) : (
          <div>
            {!searchLower && <label className="wl-game-selector">Game
              <select aria-label="Game" value={mobileGame} onChange={e => setSelectedGame(e.target.value)}>
                {gameEntries.map(([label]) => <option key={label} value={label}>{(gameTitles.get(label) || label).replace('::', ' ').trim()}</option>)}
              </select>
            </label>}
            <div className="wl-games">
            {gameEntries.map(([gameLabel, entries]) => {
              const tableNums = getTableNums(gameLabel);
              const fullQueue = waitlistByGame[gameLabel];
              const waiting = fullQueue.filter(entry => entry.status === 'waiting');
              const waitMinutes = averageWaitMinutes(waiting);

              // Find must-move chain for this game using NORMALIZED stakes and multi-word safe parser
              const parsedCol = parseGameLabel(gameLabel);
              const cardTitle = (gameTitles.get(gameLabel) || gameLabel).replace('::', ' ').trim();
              const colGameType = parsedCol.gameType.toLowerCase();
              const colStakesNorm = normStakes(parsedCol.stakes);
              const empiricalEtaLabel =
                etaByGameKey[`${colGameType}::${colStakesNorm}`]
                || etaByGameKey[`${colGameType}::`]
                || null;
              const mmGroup = mmGroups.find(g =>
                (g.game_type || '').toLowerCase() === colGameType &&
                normStakes(g.stakes) === colStakesNorm
              );
              const chain = Array.isArray(mmGroup?.chain) ? mmGroup.chain : [];
              const mmTables = chain.filter((g, i) => i > 0 && g.is_must_move && Array.isArray(g.seats) && g.seats.length > 0);

              return (
                <section key={gameLabel} aria-label={cardTitle} className="wl-game" data-selected={Boolean(searchLower) || gameLabel === mobileGame}>
                  <div className="wl-card" style={{ borderColor: c.borderColor }}>
                    <div className="wl-card-heading" style={{ background: headerGradient, borderBottom: headerBorderBottom }}>
                      <button type="button" className="wl-game-control wl-game-close" aria-label={`Close ${cardTitle}`} onClick={() => handleRemoveGame(gameLabel)}><X size={18} strokeWidth={2.4} /></button>
                      <div className="wl-game-identity">
                        <button type="button" className="wl-game-title" aria-label={`Edit ${cardTitle}`}
                          onClick={() => {
                            // A game with a table opens its table view; a list with no table opens the edit form.
                            if (gameTables(gameLabel, allLiveGames).length > 0) return setTableView(gameLabel);
                            const parsed = parseGameLabel(gameLabel);
                            setEditGame({ oldLabel: gameLabel, gameType: parsed.gameType, stakes: parsed.stakes,
                              canMerge: allGames.length > 1, canSetMain: tableNums.length > 1, running: tableNums.length > 0 });
                          }}>{cardTitle}</button>
                        <span className="wl-count">
                          <span>{waiting.length} Waiting</span>
                          {empiricalEtaLabel ? (
                            <span data-testid="desk-game-eta-band">{empiricalEtaLabel}</span>
                          ) : (
                            waitMinutes !== null && <span>{waitMinutes} Min Avg</span>
                          )}
                        </span>
                      </div>
                      <button type="button" className="wl-game-control wl-game-add" aria-label={`Add Player To ${cardTitle}`} onClick={() => openAddPlayer(gameLabel)}>
                        <Plus size={18} strokeWidth={2.4} />
                      </button>
                    </div>

                    {/* Active Table Numbers Sub-Row */}
                    <div style={{ padding: '5px 8px', textAlign: 'center', fontSize: '13px', color: `${c.textColor}AA`, borderBottom: `1px solid ${c.borderColor}55`, background: c.cardBgColor, fontWeight: 700, letterSpacing: '0.5px' }}>
                      {tableNums.length > 0 ? tableNums.map((tn, i) => (
                        <span key={tn}>
                          {i > 0 && ' · '}
                          <span style={{ color: tableRoles.get(String(tn)) === 'Main' ? accentText : c.textColor, fontWeight: tableRoles.get(String(tn)) === 'Main' ? 800 : undefined }}>
                            {[`T${tn}`, tableRoles.get(String(tn)), openByTable.has(String(tn)) && (openByTable.get(String(tn)) > 0 ? `(${openByTable.get(String(tn))} Open)` : '(Full)')].filter(Boolean).join(' ')}
                          </span>
                        </span>
                      )) : null}
                      {tableNums.length > 0 && ' · '}{deskGameAvailability(publicDetails, parsedCol.gameType, parsedCol.stakes)}
                      {tableNums.length > 1 && !tableNums.some(tn => tableRoles.has(String(tn))) && (
                        <button type="button" className="wl-main-key" onClick={() => openMergeGame(gameLabel, 'main')}>Set Main Game</button>
                      )}
                    </div>

                    {tableNums.length === 0 && !filtering && (
                      <MergePrompt label={gameLabel} columns={deskColumns} venueGameTypes={venueGameTypes} splits={splitLists}
                        onMerge={(from, into) => openMergeGame(from, 'merge', into)} />
                    )}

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
                                  : isSelected ? 'rgba(16, 84, 174,0.08)'
                                      : 'transparent'
                              }}
                            >
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0, flex: '1 1 110px', overflowWrap: 'anywhere' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                  <span style={{
                                    fontSize: `${c.playerFontSize}px`, fontWeight: 700, letterSpacing: '0.2px',
                                    // The stock cobalt is unreadable as words on the dark row; a color the desk chose stays.
                                    color: isCalled && String(c.accentColor).toUpperCase() !== '#1054AE' ? c.accentColor : c.textColor,
                                    lineHeight: 1.15
                                  }}>
                                    {isCalled ? 'Called · ' : `${entry.place_in_line ?? (waiting.indexOf(entry) + 1)}. `}{titleCase(entry.player_name)}
                                  </span>
                                  {searchLower && /\d{4}$/.test(String(entry.player_phone || '').replace(/\D/g, '')) && (
                                    <small>Phone Ending {String(entry.player_phone).replace(/\D/g, '').slice(-4)}</small>
                                  )}
                                  <EarnedTierBadge badge={badgeForId(tierBadges, entry.player_id)} />
                                  {isCheckedIn && <CheckCircle size={14} color="#F2F7FF" title="Arrived" />}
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
                                      background: '#132A42', color: '#F2F7FF'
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
                                  onClick={() => isCalled ? openSeatPicker(entry) : handleCall(entry)}>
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
                                  {(() => {
                                    const hasPushAck = Boolean(entry.webpush_ack_at);
                                    const hasFailoverSent = Boolean(entry.call_sms_failover_sent_at || entry.sms_failover_sent_at);
                                    const isPushDeferralActive = Boolean(entry.sms_failover_due_at) && !hasPushAck && !hasFailoverSent;
                                    return (
                                      <>
                                        {(hasPushAck || hasFailoverSent || isPushDeferralActive) && (
                                          <span
                                            data-testid="desk-push-failover-pill"
                                            style={{
                                              padding: '2px 8px',
                                              borderRadius: '999px',
                                              fontSize: '11px',
                                              fontWeight: 700,
                                              background: '#102238',
                                              border: '1px solid #1054AE',
                                              color: '#F2F7FF',
                                            }}
                                          >
                                            {hasPushAck
                                              ? 'Push Seen'
                                              : hasFailoverSent
                                                ? 'SMS Backup Sent'
                                                : 'Awaiting Push Ack'}
                                          </span>
                                        )}
                                        {isPushDeferralActive && (
                                          <button
                                            type="button"
                                            data-testid="desk-send-sms-backup-btn"
                                            disabled={Boolean(actionLock || failoverBusyId)}
                                            onClick={() => handleSendSmsBackup(entry)}
                                            style={{ minHeight: '44px', padding: '6px 12px', fontWeight: 700 }}
                                          >
                                            Send SMS Backup
                                          </button>
                                        )}
                                      </>
                                    );
                                  })()}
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
                                onSeat={openSeatPicker}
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

                  {/* ═══ MUST-MOVE SIDE COLUMNS (Lazy-Loaded) ═══ */}
                  {mmTables.length > 0 && (
                    <WaitlistMustMoveColumns
                      chain={chain}
                      custom={c}
                      accentText={accentText}
                      nowMs={nowMs}
                      moveLoading={moveLoading}
                      onMoveMustMove={handleMoveMustMove}
                    />
                  )}
                </section>
              );
            })}
            </div>
          </div>
        )}
        </main>

        <div className="wl-dialogs">
        {seatModal && (
          <WaitlistSeatPicker
            entry={seatModal}
            seatPreferences={seatModalPrefs}
            clubName={club.name}
            activeTables={activeTables}
            tableRoles={tableRoles}
            otherEntries={otherSpots(seatModal).map(row => ({ ...row, label: signupGameLabel(row) }))}
            removeOtherIds={removeOtherIds}
            onKeepChange={(id, keep) => setRemoveOtherIds(ids => keep ? ids.filter(other => other !== id) : [...ids, id])}
            errorMessage={seatIssue?.message}
            blockedSeat={seatIssue?.tableSnapshot === tables ? seatIssue : null}
            busy={Boolean(actionLock)}
            custom={c}
            onSeat={(table, number) => handleSeat(seatModal, table, number)}
            onClose={() => setSeatModal(null)}
          />
        )}

        {/* ═══ LAZY-LOADED MULTI-GAME ADD PLAYER MODAL ═══ */}
        {showAddWalkIn && (
          <AddPlayerModal
            onSubmit={handleAddWalkIn}
            entries={activeWaitlist}
            holdMinutes={holdMinutes}
            onOpenEntry={(entry) => {
              addPrefillLookupCtrlRef.current?.abort();
              setAddPlayerPrefill({ name: '', phone: '' });
              setShowAddWalkIn(false);
              setSearchQuery('');
              setSourceFilter('all');
              const label = canonicalLabelByNormKey[waitlistGameKey(entry.game_type, entry.stakes)];
              if (label) setSelectedGame(label);
              setSelectedPlayer(entry);
              requestAnimationFrame(() => document.getElementById(`wl-entry-${entry.id}`)?.scrollIntoView({ block: 'center' }));
            }}
            onClose={() => {
              addPrefillLookupCtrlRef.current?.abort();
              setAddPlayerPrefill({ name: '', phone: '' });
              setShowAddWalkIn(false);
            }}
            boardGames={Object.keys(waitlistByGame)}
            excludedGameKeys={cashProjection.excludedGameKeys}
            submittingRef={addPlayerBusyRef}
            venueGameTypes={venueGameTypes}
            custom={custom}
            defaultGame={addGameType}
            defaultSource={addDefaultSource}
            initialName={addPlayerPrefill.name}
            initialPhone={addPlayerPrefill.phone}
            deskFilter={
              <label className="wl-desk-filter">
                Source Filter
                <select aria-label="Source Filter" disabled={Boolean(searchLower)} value={searchLower ? 'all' : sourceFilter} onChange={e => setSourceFilter(e.target.value)}>
                  {SOURCE_FILTERS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
                </select>
              </label>
            }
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
          <WaitlistHistoryDrawer isCurrentClub={club.current}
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
        <WaitlistQrActionBar
          venueId={venueId}
          waitlists={activeWaitlist}
          gameLabels={custom.gameTypes || []}
          onCheckIn={handleCheckIn}
          onCallPlayer={handleCall}
          onRefresh={fetchData}
        />

        {/* ═══ LAZY-LOADED TABLE CHANGE QUEUE DRAWER ═══ */}
        {showTableChanges && (
          <TableChangeDrawer
            open={showTableChanges}
            venueId={venueId}
            tables={tables}
            entries={tableChangeEntries}
            nowMs={nowMs}
            custom={custom}
            actionLock={actionLock}
            onToast={setToast}
            onRefresh={() => fetchData()}
            onClose={() => setShowTableChanges(false)}
            onAddNew={() => {
              setShowTableChanges(false);
              openAddPlayer('', 'table_change');
            }}
            onCall={handleCall}
            onSeat={(entry) => { setShowTableChanges(false); openSeatPicker(entry); }}
            onRemove={handleRemove}
            onReorder={(entry, dir) => handleReorder(entry, dir, tableChangeEntries)}
          >
            <TableChangeBoardPanel
              venueId={venueId}
              tables={tables}
              nowMs={nowMs}
              onToast={setToast}
              onRefresh={() => fetchData()}
            />
          </TableChangeDrawer>
        )}

        {/* ═══ LAZY-LOADED SECONDARY MODALS (Edit Game, Add Game, Desk Customization) ═══ */}
        {priorityMove && <WaitlistPriorityDialog move={priorityMove} venueId={venueId} club={club}
          onDismiss={() => setPriorityMove(null)}
          onChanged={moved => {
            setPriorityMove(null);
            fetchData();
            if (moved) broadcastChange('waitlist');
            else showBanner('none', 'The Queue Changed. Review The List And Try Again');
          }} />}
        {closeGame && <CloseGameDialog game={closeGame} onSubmit={submitCloseGame}
          onMerge={allGames.length > 1 ? () => openMergeGame(closeGame.label) : undefined}
          onDismiss={() => { if (!removeGameRef.current) setCloseGame(null); }} />}
        {tableView && gameTables(tableView, allLiveGames).length > 0 && <RunningGameSheet
          game={deskColumn(tableView)} tables={gameTables(tableView, allLiveGames)} nowMs={nowMs}
          waiting={deskColumn(tableView).waiting} nextWaiting={(waitlistByGame[tableView] || [])[0] || null}
          canMerge={allGames.length > 1}
          onMove={submitSeatMove}
          onSeatNext={entry => { setTableView(null); openSeatPicker(entry); }}
          onMerge={() => openMergeGame(tableView)} onMain={() => openMergeGame(tableView, 'main')}
          onRemove={() => { const label = tableView; setTableView(null); handleRemoveGame(label); }}
          onRename={() => { const label = tableView; const parsed = parseGameLabel(label); setTableView(null);
            setEditGame({ oldLabel: label, gameType: parsed.gameType, stakes: parsed.stakes, running: true, pin: '' }); }}
          onSplit={() => { const label = tableView; setTableView(null); setSplitGame(label); }}
          onBreakFeeder={table => { const group = mmGroups.find(g => (g.chain || []).some(game => String(game.id) === String(table.id)));
            if (group) { setTableView(null); setBreakFeeder({ group, feederGameId: table.id }); } }}
          onDismiss={() => setTableView(null)} />}
        {splitGame && <SplitTableDialog
          game={{ label: splitGame, title: gameTitles.get(splitGame), tables: getTableNums(splitGame),
            mainTable: getTableNums(splitGame).find(tn => tableRoles.get(String(tn)) === 'Main') ?? null }}
          venueGameTypes={venueGameTypes} takenLabels={allGames.map(([label]) => label)}
          onDismiss={() => setSplitGame(null)} onSubmit={submitSplitTable} />}
        {breakFeeder && <BreakFeederDialog group={breakFeeder.group} feederGameId={breakFeeder.feederGameId}
          onDismiss={() => setBreakFeeder(null)} onPreview={previewFeederBreak} onSubmit={submitFeederBreak} />}
        {mergeGame && <MergeGameDialog key={mergeGame.mode + mergeGame.label} mode={mergeGame.mode}
          game={deskColumn(mergeGame.label)} columns={deskColumns} initialInto={mergeGame.into}
          currentMain={getTableNums(mergeGame.label).find(tn => tableRoles.get(String(tn)) === 'Main') ?? null}
          onSubmit={submitMergeGame} onDismiss={() => setMergeGame(null)} />}
        {(editGame || showAddGame || showSettings) && (
          <WaitlistSecondaryModals
            custom={custom}
            defaultCustom={DEFAULT_CUSTOM}
            editGame={editGame}
            setEditGame={setEditGame}
            onRenameGame={handleRenameGame}
            onRemoveGame={handleRemoveGame}
            onMergeGame={openMergeGame}
            onCloseEditGame={() => setEditGame(null)}
            showAddGame={showAddGame}
            newGameType={newGameType}
            setNewGameType={setNewGameType}
            newGameStakes={newGameStakes}
            setNewGameStakes={setNewGameStakes}
            newGameTable={newGameTable}
            setNewGameTable={setNewGameTable}
            onAddGame={handleAddGame}
            venueGameTypes={venueGameTypes}
            boardColumns={allGames.map(([label]) => deskColumn(label))}
            onCloseAddGame={() => setShowAddGame(false)}
            showSettings={showSettings}
            onSaveSettings={async newCustom => {
              if (await saveCustomization(newCustom)) {
                initialCustomRef.current = null;
                setShowSettings(false);
                showBanner('sent', 'Desk Settings Saved');
              }
            }}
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
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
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
        .wl-summary,.wl-count { font-size:14px; font-weight:700; color:var(--sd-silver, #d7e6f3); }
        .wl-toolbar,.wl-tools,.wl-game-selector,.wl-row-actions,.wl-card-heading { display:flex; align-items:center; gap:8px; }
        .wl-toolbar,.wl-tools { padding:10px 16px; background:var(--sd-surface, #091827); flex-wrap:wrap; }
        .wl-tools { border-top:1px solid var(--sd-border, #324a61); }
        .wl-toolbar button,.wl-tools button,.wl-toolbar select,.wl-game-selector select,.wl-row-actions button,.wl-game-control,.wl-close {
          display:inline-flex; align-items:center; justify-content:center; gap:6px; min-height:40px; padding:7px 12px;
          color:var(--sd-text, #eaf6ff); background:var(--sd-surface-elevated, #11283e); border:1px solid var(--sd-line, #49657c); border-radius:6px; font:inherit; font-size:14px; font-weight:650; cursor:pointer;
        }
        .wl-toolbar .wl-primary,.wl-row-actions .wl-next { background:#1054ae; border-color:#46627d; color:white; }
        .wl-desk button:disabled { opacity:.6; }
        .wl-desk :focus-visible { outline:2px solid var(--sd-focus-ring, #1054ae); outline-offset:2px; }
        .wl-search { display:flex; align-items:center; gap:8px; flex:1 1 180px; max-width:440px; min-width:0; padding:0 12px; background:var(--sd-field-bg, #101f30); border:1px solid var(--sd-line, #49657c); border-radius:6px; color:var(--sd-silver, #b5d6ef); }
        .wl-search input { min-width:0; width:100%; min-height:38px; color:var(--sd-text, #edf7ff); background:transparent; border:0; font:inherit; font-size:14px; }
        .wl-games { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); align-items:start; gap:12px; padding:12px 16px; }
        .wl-card { border:1px solid; border-radius:8px; overflow:hidden; }
        .wl-game { min-width:0; display:grid; gap:6px; }
        .wl-card-heading { padding:8px 10px; display:grid; grid-template-columns:32px minmax(0,1fr) 32px; font-size:clamp(18px,2vw,24px); }
        .wl-game-identity { display:flex; align-items:center; justify-content:center; gap:clamp(10px,2vw,28px); min-width:0; }
        .wl-game-identity .wl-count { flex:none; }
        .wl-game-title { min-height:44px; min-width:0; overflow-wrap:anywhere; padding:0; border:0; background:transparent; color:white; font:inherit; font-size:1em; font-weight:800; cursor:pointer; }
        .wl-count { display:grid; text-align:center; font-size:.75em; line-height:1.15; color:white; }
        .wl-call-receipt { display:flex; align-items:center; gap:6px 12px; flex-wrap:wrap; width:100%; font-size:12px; color:var(--sd-silver, #c5dcef); }
        .wl-call-receipt button { cursor:pointer; color:var(--sd-text, #eaf6ff); padding:4px 9px; background:var(--sd-surface-elevated, #11283e); border:1px solid var(--sd-line, #49657c); border-radius:5px; }
        .wl-desk-filter { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:14px; }
        .wl-sync { font-size:12px; color:var(--sd-silver, #b8cfe1); }
        .wl-signup-result { display:grid; gap:8px; margin-top:14px; border-top:1px solid var(--sd-border, #49657c); padding-top:12px; }
        .wl-signup-result button,.wl-signup-submit { border:1px solid var(--sd-line, #6e93b8); color:var(--sd-text, #f1f7ff); background:var(--sd-surface-elevated, #173451); padding:9px 12px; border-radius:6px; cursor:pointer; }
        .wl-signup-submit { width:100%; display:flex; align-items:center; justify-content:center; gap:8px; margin-top:14px; font-weight:700; min-height:44px; background:#1054ae; color:white; }
        .wl-game-control { box-sizing:border-box; width:32px; height:36px; min-height:36px; padding:0; background:var(--sd-surface-elevated, #113859); }
        .wl-main-key { margin-left:8px; min-height:44px; padding:3px 10px; border:1px solid #46627d; border-radius:6px; color:#f2f7ff; font:inherit; font-size:12px; font-weight:800; letter-spacing:.03em; cursor:pointer;
          background-color:#0e2236; background-image:var(--sd-cobalt); box-shadow:var(--sd-key-depth); }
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
          /* Every key on a phone takes the 44px touch height the satin keys use. */
          .wl-toolbar button,.wl-tools button,.wl-toolbar select,.wl-game-selector select,.wl-row-actions button,.wl-close { min-height:44px; }
          .wl-game-control { width:44px; height:44px; min-height:44px; }
          .wl-card-heading { grid-template-columns:44px minmax(0,1fr) 44px; }
        }
      `} />
    </>
  );
}
