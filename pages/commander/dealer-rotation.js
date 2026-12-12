import { floorOperationKey, finishFloorOperation } from '../../src/lib/commander/floorOperationKey';
/**
 * Dealer Rotation Manager - Table Captain 1:1+ Edition
 * /commander/dealer-rotation
 *
 * Floor managers use this to:
 * - Run One-Tap "Push String" automation along a configurable table rotation order
 * - See all active dealers grouped by status (Dealing / On Break / Available / Off Duty)
 * - Track per-shift Down Count & Minutes In Current Down with 30-min Push Due alert badge
 * - Check dealer Game Certifications before pushing/assigning onto Mixed/PLO tables
 * - Push dealers to exact tables without double-booking or overwriting Table 1
 * - Send dealers On Break, Return From Break, or Clock Off consistently
 * - Inspect today's accurate rotation history & shift summary
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  RefreshCw, Clock, Users, ArrowRightLeft, Coffee,
  CheckCircle2, AlertTriangle, RotateCcw, ChevronDown, ChevronUp,
  History, Play, ArrowRight, Power, ShieldAlert, X, Scale,
  Volume2, VolumeX, Undo2, Trophy, WifiOff
} from 'lucide-react';
import dynamic from 'next/dynamic';
const SkeletonDark = dynamic(() => import('../../src/components/ui/SkeletonDark'), { ssr: false });
const PushStringPanel = dynamic(() => import('../../src/components/commander/dealers/PushStringPanel'), { ssr: false });
const DealerFairnessOptimizerPanel = dynamic(() => import('../../src/components/commander/dealers/DealerFairnessOptimizerPanel'), { ssr: false });
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinPanel } from '../../src/components/commander/shared/Satin';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { useFocusParam } from '../../src/lib/commander/useFocusParam';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../src/hooks/useClientNow';
import { pickIncomingDealer } from '../../src/lib/commander/dealerString';
import { DEALER_PUSH_DUE_MINUTES } from '../../src/lib/commander/floorAttention';
import { playToneSequence } from '../../src/lib/commander/soundEngine';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import FloorDataStatus from '../../src/components/commander/shared/FloorDataStatus';

// Shared with Needs Attention so both screens call a dealer Push Due at the same point.
const PUSH_THRESHOLD = DEALER_PUSH_DUE_MINUTES;
const PUSH_WARNING = 25;   // minutes before Push Soon cyan warning
const DOWN_CHIME_STORAGE_KEY = 'cmd_dealer_down_chime_enabled';

function playGentleDownChime(force = false) {
  return playToneSequence(
    [
      { freq: 587.33, delay: 0, duration: 0.16, type: 'sine', gain: 0.12 },
      { freq: 880, delay: 0.16, duration: 0.24, type: 'sine', gain: 0.14 },
    ],
    { force }
  );
}

function isTournamentTable(table) {
  if (!table || typeof table !== 'object') return false;
  return (
    String(table.mode || '').toLowerCase() === 'tournament'
    || String(table.table_purpose || '').toLowerCase() === 'tournament'
    || table.tournament_id != null
  );
}

/* ─── Pure Helpers ───────────────────────────────────────────── */

function normalizeGameFamily(gameType) {
  const raw = String(gameType || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'nlh' || raw === 'nlhe' || raw.includes('no limit') || raw.includes('hold')) {
    if (raw.includes('limit') && !raw.includes('no limit')) return 'limit';
    return 'nlh';
  }
  if (raw.startsWith('plo') || raw === 'o8' || raw === 'omaha' || raw === 'bigo' || raw.includes('omaha')) {
    return 'plo';
  }
  if (raw.includes('mix') || raw === 'horse' || raw === '8game' || raw === '8-game') return 'mixed';
  if (raw.includes('stud') || raw === 'razz') return 'stud';
  if (raw === 'limit' || raw === 'lhe' || raw === 'flhe') return 'limit';
  return raw;
}

function isDealerCertifiedForGame(dealer, gameType) {
  const family = normalizeGameFamily(gameType);
  if (!family) return true; // no active game type to check against
  const certs = Array.isArray(dealer?.certified_games) ? dealer.certified_games : [];
  if (certs.length === 0) return true; // unset certs treated as unconfigured
  const normalizedCerts = new Set(certs.map(normalizeGameFamily));
  return normalizedCerts.has(family);
}

function formatGameLabel(gameType) {
  const raw = String(gameType || '').trim();
  if (!raw) return '';
  return raw.toUpperCase();
}

function minutesSince(dateStr, nowMs) {
  if (!dateStr || !nowMs) return 0;
  const diff = Math.floor((nowMs - new Date(dateStr).getTime()) / 60000);
  return diff > 0 ? diff : 0;
}

function durationMinutes(startedAt, endedAt) {
  if (!startedAt || !endedAt) return 0;
  return Math.max(0, Math.round((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 60000));
}

function extractErrorMsg(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  return fallback;
}

/* ─── Page ───────────────────────────────────────────────────── */

export default function DealerRotation() {
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-dealer-rotation'); }, []);

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [dealers, setDealers] = useState([]);
  const [tables, setTables] = useState([]);
  const [games, setGames] = useState([]);
  const [rotations, setRotations] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [now, setNow] = useClientNow({ asNumber: true });
  const [pushTarget, setPushTarget] = useState(null);      // dealerId expanding Push picker
  const [dealerQuery, setDealerQuery] = useState('');
  const [assignTarget, setAssignTarget] = useState(null);  // dealerId expanding Assign picker
  const [actionLoading, setActionLoading] = useState(null); // dealerId
  const [showHistory, setShowHistory] = useState(false);
  const [showOffDuty, setShowOffDuty] = useState(false);
  // The push string advances through PushStringPanel only (server slot order,
  // one request shape, one operation key). The page-level button calls the
  // panel's own handler through this ref.
  const pushAdvanceRef = useRef(null);
  const [pushAdvance, setPushAdvance] = useState({ block: null, canAdvance: false, advancing: false });
  const [showFairnessOptimizer, setShowFairnessOptimizer] = useState(false);
  const [panelRefreshKey, setPanelRefreshKey] = useState(0);
  const [toast, setToast] = useState(null);
  const lastGood = useLastGoodData();
  const { succeed: markLoaded, fail: keepLastGood } = lastGood;

  // Wave 2: Swap Dealers, Undo Last Push, Break Queue, Pool Tabs, Down Chime, Reconcile Banner
  const [poolFilter, setPoolFilter] = useState('combined'); // 'cash' | 'tournament' | 'combined'
  const [breakQueueData, setBreakQueueData] = useState([]);
  const [suggestedRelief, setSuggestedRelief] = useState(null);
  const [undoInfo, setUndoInfo] = useState(null);
  const [showUndoPreview, setShowUndoPreview] = useState(false);
  const [undoLoading, setUndoLoading] = useState(false);
  const [showSwapPanel, setShowSwapPanel] = useState(false);
  const [swapTableA, setSwapTableA] = useState('');
  const [swapTableB, setSwapTableB] = useState('');
  const [swapOverrideCert, setSwapOverrideCert] = useState(false);
  const [swapCertWarnings, setSwapCertWarnings] = useState([]);
  const [swapLoading, setSwapLoading] = useState(false);
  const [chimeEnabled, setChimeEnabled] = useState(false);
  const [roomPushInterval, setRoomPushInterval] = useState(PUSH_THRESHOLD);
  const chimedRotationsRef = useRef(new Set());
  const [reconcileState, setReconcileState] = useState(null); // null | { status: 'interrupted' | 'reconciling' | 'confirmed', actionLabel }

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Restore opt-in down chime setting and room push interval from localStorage (hydration-safe)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const savedChime = window.localStorage.getItem(DOWN_CHIME_STORAGE_KEY);
      if (savedChime === '1') setChimeEnabled(true);
      if (venueId) {
        const savedInterval = parseInt(window.localStorage.getItem(`cmd_push_interval_${venueId}`), 10);
        if (Number.isFinite(savedInterval) && savedInterval >= 15 && savedInterval <= 60) {
          setRoomPushInterval(savedInterval);
        }
      }
    } catch {
      // ignore storage errors
    }
  }, [venueId]);

  // Auth guard
  useEffect(() => {
    const stored = getStaffSession();
    if (!stored) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const parsed = JSON.parse(stored);
      if (!parsed || !parsed.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(parsed);
      setVenueId(parsed.venue_id);
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  const fetchData = useCallback(async (signal) => {
    if (!venueId) return;
    const sigOpt = signal instanceof AbortSignal ? { signal } : {};
    try {
      const [dealersResp, tablesResp, rotationsResp, gamesResp, breakResp, undoResp] = await Promise.all([
        commanderFetch(`/api/commander/dealers?venue_id=${venueId}`, sigOpt),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, sigOpt),
        commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}&include_ended=1`, sigOpt),
        commanderFetch(`/api/commander/games/venue/${venueId}`, sigOpt),
        commanderFetch(`/api/commander/dealers/rotation?venue_id=${venueId}&include_tournaments=true`, sigOpt).catch(() => null),
        commanderFetch(`/api/commander/dealers/undo-push?venue_id=${venueId}`, sigOpt).catch(() => null),
      ]);

      const [dealersJson, tablesJson, rotationsJson, gamesJson, breakJson, undoJson] = await Promise.all([
        readJson(dealersResp),
        readJson(tablesResp),
        readJson(rotationsResp),
        readJson(gamesResp),
        breakResp ? readJson(breakResp) : Promise.resolve(null),
        undoResp ? readJson(undoResp) : Promise.resolve(null),
      ]);

      const failedSource = [
        [dealersResp, dealersJson, 'Dealer Roster'],
        [tablesResp, tablesJson, 'Tables'],
        [rotationsResp, rotationsJson, 'Dealer Rotations'],
        [gamesResp, gamesJson, 'Active Games'],
      ].find(([response, payload]) => apiFailed(response, payload));
      if (failedSource) {
        // After the first load a failed refresh keeps the last rotation on screen.
        if (!keepLastGood()) setLoadError(apiError(...failedSource));
        return false;
      }
      setLoadError(null);
      markLoaded();

      const dPayload = apiData(dealersJson);
      const dealersArr = asArray(dPayload.dealers).length > 0
        ? asArray(dPayload.dealers)
        : asArray(dealersJson?.dealers).length > 0
          ? asArray(dealersJson?.dealers)
          : asArray(dealersJson?.data);
      setDealers(dealersArr.filter(d => d && d.is_active !== false));

      const tPayload = apiData(tablesJson);
      const tablesArr = asArray(tPayload.tables).length > 0
        ? asArray(tPayload.tables)
        : asArray(tablesJson?.data);
      setTables(tablesArr);

      const gPayload = apiData(gamesJson);
      const gamesArr = asArray(gPayload.games).length > 0
        ? asArray(gPayload.games)
        : asArray(gamesJson?.data);
      setGames(gamesArr);

      const rPayload = apiData(rotationsJson);
      const allRotations = asArray(rPayload.rotations).length > 0
        ? asArray(rPayload.rotations)
        : asArray(rotationsJson?.data);
      setRotations(allRotations.filter(r => r && !r.ended_at));
      setHistory(allRotations.filter(r => r && r.ended_at));

      if (breakResp && breakResp.ok && breakJson?.success) {
        const bPayload = apiData(breakJson);
        setBreakQueueData(asArray(bPayload.break_queue));
        setSuggestedRelief(bPayload.suggested_relief_dealer || null);
      }

      if (undoResp && undoResp.ok && undoJson?.success) {
        const uPayload = apiData(undoJson);
        setUndoInfo(uPayload);
        if (!uPayload?.eligible) setShowUndoPreview(false);
      }
      return true;
    } catch (err) {
      if (err?.name === 'AbortError') return false;
      console.warn('[DealerRotation] fetch error:', err);
      if (!keepLastGood()) setLoadError('Could Not Load Dealer Rotation');
      return false;
    } finally {
      setLoading(false);
    }
  }, [venueId, markLoaded, keepLastGood]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    const poll = setInterval(() => fetchData(controller.signal), 30000);
    const clock = setInterval(() => setNow(Date.now()), 15000);
    return () => {
      controller.abort();
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [venueId, fetchData, setNow]);

  useCommanderSync(venueId, () => fetchData(), { entities: ['dealers', 'tables', 'games'] });

  // Online event auto-reconcile when a push/swap/break write drops mid-network
  useEffect(() => {
    if (typeof window === 'undefined' || !reconcileState || reconcileState.status === 'confirmed') return;
    const handleOnline = async () => {
      setReconcileState((prev) => (prev ? { ...prev, status: 'reconciling' } : null));
      const ok = await fetchData();
      setPanelRefreshKey((k) => k + 1);
      if (ok) {
        setReconcileState((prev) => (prev ? { ...prev, status: 'confirmed' } : null));
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [reconcileState, fetchData]);

  // Opt-in 30-min down audio chime: triggers once per rotation crossing the room's push interval
  useEffect(() => {
    if (!chimeEnabled || !now || rotations.length === 0) return;
    let shouldChime = false;
    for (const r of rotations) {
      if (!r?.id || !r.started_at) continue;
      const mins = minutesSince(r.started_at, now);
      if (mins >= roomPushInterval && !chimedRotationsRef.current.has(String(r.id))) {
        chimedRotationsRef.current.add(String(r.id));
        shouldChime = true;
      }
    }
    if (shouldChime) {
      playGentleDownChime(true);
    }
  }, [chimeEnabled, now, rotations, roomPushInterval]);

  const handleToggleChime = () => {
    setChimeEnabled((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(DOWN_CHIME_STORAGE_KEY, next ? '1' : '0');
        } catch {
          // ignore storage errors
        }
      }
      if (next) {
        playGentleDownChime(true);
      }
      return next;
    });
  };

  /* ─── Derived Data ─────────────────────────────────────────── */

  const allPoolTables = useMemo(() => {
    return [...tables]
      .filter(t => {
        if (!t) return false;
        const hasGame = games.some(g =>
          (g.table_id === t.id || g.table_number === t.table_number) &&
          ['running', 'waiting', 'active'].includes(g.status)
        );
        const hasNestedGame = Array.isArray(t.commander_games) && t.commander_games.some(g => g && g.status !== 'closed');
        const isActiveTourn = isTournamentTable(t) && ['in_use', 'reserved'].includes(t.status);
        return t.status === 'in_use' || hasGame || hasNestedGame || isActiveTourn;
      })
      .sort((a, b) => Number(a.table_number || 0) - Number(b.table_number || 0));
  }, [tables, games]);

  const cashActiveTables = useMemo(
    () => allPoolTables.filter((t) => !isTournamentTable(t)),
    [allPoolTables]
  );

  const tournamentActiveTables = useMemo(
    () => allPoolTables.filter((t) => isTournamentTable(t)),
    [allPoolTables]
  );

  const activeTables = useMemo(() => {
    if (poolFilter === 'cash') return cashActiveTables;
    if (poolFilter === 'tournament') return tournamentActiveTables;
    return allPoolTables;
  }, [poolFilter, cashActiveTables, tournamentActiveTables, allPoolTables]);

  const focusedTable = activeTables.find(t => String(t.id) === router.query?.tableId);
  // ?focus=push or ?focus=assign-dealer lands on that control (Needs Attention).
  useFocusParam();

  // The string runs in table order, the same order the server advances it in.
  const orderedStringTables = activeTables;

  // Current rotation lookup
  const getActiveRotation = useCallback((dealerId) => rotations.find(r => {
    const did = r.commander_dealers?.id || r.dealer_id;
    return String(did) === String(dealerId);
  }), [rotations]);

  // P0-43 FIX: Match assigned tables by BOTH table_id AND table_number
  const assignedTableIds = useMemo(() => new Set(
    rotations
      .map(r => r.commander_tables?.id || r.table_id)
      .filter(Boolean)
      .map(String)
  ), [rotations]);

  const assignedTableNumbers = useMemo(() => new Set(
    rotations
      .map(r => r.commander_tables?.table_number ?? r.table_number)
      .filter(n => n !== null && n !== undefined)
      .map(String)
  ), [rotations]);

  const isTableAssigned = useCallback((table) => {
    if (!table) return false;
    return assignedTableIds.has(String(table.id)) || assignedTableNumbers.has(String(table.table_number));
  }, [assignedTableIds, assignedTableNumbers]);

  const unassignedTables = useMemo(
    () => activeTables.filter(t => !isTableAssigned(t)),
    [activeTables, isTableAssigned]
  );

  // Per-shift down counts & total minutes today
  const shiftStatsByDealer = useMemo(() => {
    const stats = {};
    const allToday = [...rotations, ...history];
    for (const r of allToday) {
      const did = String(r.commander_dealers?.id || r.dealer_id || '');
      if (!did) continue;
      if (!stats[did]) stats[did] = { downs: 0, lastEndedAt: 0 };
      stats[did].downs += 1;
      if (r.ended_at) {
        const ts = new Date(r.ended_at).getTime();
        if (ts > stats[did].lastEndedAt) stats[did].lastEndedAt = ts;
      }
    }
    return stats;
  }, [rotations, history]);

  // Dealer groups
  const dealingDealers = dealers.filter(d => getActiveRotation(d.id));
  const breakDealers = dealers.filter(d => !getActiveRotation(d.id) && d.current_status === 'on_break');
  const offDutyDealers = dealers.filter(d => !getActiveRotation(d.id) && d.current_status === 'off_duty');
  const availableDealers = dealers
    .filter(d => !getActiveRotation(d.id) && d.current_status !== 'on_break' && d.current_status !== 'off_duty')
    .sort((a, b) => {
      const aEnd = shiftStatsByDealer[String(a.id)]?.lastEndedAt ?? 0;
      const bEnd = shiftStatsByDealer[String(b.id)]?.lastEndedAt ?? 0;
      return aEnd - bEnd;
    });

  const getTableGameInfo = useCallback((table) => {
    if (!table) return { gameType: '', stakes: '' };
    const matchedGame = games.find(g =>
      (g.table_id === table.id || g.table_number === table.table_number) &&
      ['running', 'waiting', 'active'].includes(g.status)
    );
    const nestedGame = Array.isArray(table.commander_games)
      ? table.commander_games.find(g => g && g.status !== 'closed')
      : null;
    return {
      gameType: matchedGame?.game_type || nestedGame?.game_type || table.game_type || '',
      stakes: matchedGame?.stakes || nestedGame?.stakes || table.stakes || '',
    };
  }, [games]);

  const getTableInfo = useCallback((rotation) => {
    const tbl = rotation?.commander_tables;
    const tableId = tbl?.id || rotation?.table_id || null;
    const tableNum = tbl?.table_number ?? rotation?.table_number ?? null;
    const matchedTable = tables.find(t =>
      (tableId && String(t.id) === String(tableId)) ||
      (tableNum != null && String(t.table_number) === String(tableNum))
    );
    const gameInfo = getTableGameInfo(matchedTable || tbl);
    return {
      id: tableId || matchedTable?.id || null,
      number: tableNum ?? matchedTable?.table_number ?? '?',
      gameType: gameInfo.gameType,
      stakes: gameInfo.stakes,
    };
  }, [tables, getTableGameInfo]);

  const getDealerOnTable = useCallback((table) => {
    if (!table) return null;
    const rot = rotations.find(r =>
      (r.table_id && String(r.table_id) === String(table.id)) ||
      (r.commander_tables?.id && String(r.commander_tables.id) === String(table.id)) ||
      ((r.commander_tables?.table_number ?? r.table_number) != null && String(r.commander_tables?.table_number ?? r.table_number) === String(table.table_number))
    );
    if (!rot) return null;
    return dealers.find(d => String(d.id) === String(rot.commander_dealers?.id || rot.dealer_id)) || {
      id: rot.dealer_id,
      name: rot.dealer_name || 'Dealer',
    };
  }, [rotations, dealers]);

  // Preview incoming dealer & outgoing-to-break dealer for Push String
  // Same rule as the push-string panel and the server (pickIncomingDealer):
  // the two used to name different dealers at the same moment (D-10).
  const nextIncomingDealer = useMemo(() => {
    const lastTbl = orderedStringTables[orderedStringTables.length - 1];
    const lastDealer = getDealerOnTable(lastTbl);
    const lastEnded = {};
    for (const [id, st] of Object.entries(shiftStatsByDealer)) lastEnded[id] = st.lastEndedAt || 0;
    return pickIncomingDealer({
      dealers,
      dealingIds: new Set(dealers.filter(d => getActiveRotation(d.id)).map(d => String(d.id))),
      goingToBreakId: lastDealer?.id || null,
      lastEnded,
    });
  }, [dealers, getActiveRotation, shiftStatsByDealer, orderedStringTables, getDealerOnTable]);

  const lastStringDealer = useMemo(() => {
    if (orderedStringTables.length === 0) return null;
    return getDealerOnTable(orderedStringTables[orderedStringTables.length - 1]);
  }, [orderedStringTables, getDealerOnTable]);

  /* ─── Actions ──────────────────────────────────────────────── */

  const callAction = async (action, dealerId, tableId = null, extraPayload = {}) => {
    if (actionLoading) return;
    setActionLoading(dealerId);
    try {
      const body = { venue_id: venueId, dealer_id: dealerId || undefined, table_id: tableId || undefined,
        action: action || undefined, ...extraPayload };
      body.expected_rotation = getActiveRotation(dealerId)?.id || null;
      if (tableId) {
        const table = tables.find(row => row.id === tableId);
        body.expected_target_rotation = rotations.find(row => (row.table_id || row.commander_tables?.id) === tableId ||
          (table && String(row.table_number ?? row.commander_tables?.table_number) === String(table.table_number)))?.id || null;
      }
      const dealer = dealers.find(row => String(row.id) === String(dealerId));
      if (dealer) body.expected_status = dealer.current_status ?? null;
      body.request_id = floorOperationKey(venueId, 'dealer', body);
      const res = await commanderFetch('/api/commander/dealers/rotations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const msg = extractErrorMsg(json, `Action Failed (${res.status})`);
        setToast({ type: 'error', text: msg });
        return;
      }
      finishFloorOperation(venueId, 'dealer');
      setPushTarget(null);
      setAssignTarget(null);
      await fetchData();
      setPanelRefreshKey((k) => k + 1);
      broadcastChange('dealers');
      broadcastChange('tables');
      const payload = apiData(json);
      setReconcileState(null);
      setToast({ type: 'success', text: payload.message || 'Rotation Updated' });
    } catch (err) {
      console.warn(`[DealerRotation] ${action} error:`, err);
      setReconcileState({ status: 'interrupted', actionLabel: 'Dealer Rotation Update' });
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
    } finally {
      setActionLoading(null);
    }
  };

  // Tables currently holding an active dealer (eligible for Swap Two Dealers)
  const swappableTables = useMemo(() => {
    return allPoolTables
      .map((t) => {
        const rot = rotations.find((r) => (
          (r.table_id && String(r.table_id) === String(t.id))
          || (r.commander_tables?.id && String(r.commander_tables.id) === String(t.id))
          || ((r.commander_tables?.table_number ?? r.table_number) != null && String(r.commander_tables?.table_number ?? r.table_number) === String(t.table_number))
        ));
        if (!rot) return null;
        const dealerObj = dealers.find((d) => String(d.id) === String(rot.commander_dealers?.id || rot.dealer_id)) || {
          id: rot.dealer_id,
          name: rot.dealer_name || 'Dealer',
          certified_games: [],
        };
        const gameInfo = getTableGameInfo(t);
        return {
          table: t,
          rotation: rot,
          dealer: dealerObj,
          gameType: gameInfo.gameType,
          stakes: gameInfo.stakes,
        };
      })
      .filter(Boolean);
  }, [allPoolTables, rotations, dealers, getTableGameInfo]);

  const swapEntryA = swappableTables.find((x) => String(x.table.id) === String(swapTableA)) || null;
  const swapEntryB = swappableTables.find((x) => String(x.table.id) === String(swapTableB)) || null;

  const openSwapModal = () => {
    setSwapCertWarnings([]);
    setSwapOverrideCert(false);
    if (swappableTables.length >= 2) {
      setSwapTableA(String(swappableTables[0].table.id));
      setSwapTableB(String(swappableTables[1].table.id));
    } else {
      setSwapTableA('');
      setSwapTableB('');
    }
    setShowSwapPanel(true);
  };

  const executeSwapDealers = async () => {
    if (!swapEntryA || !swapEntryB || swapEntryA.table.id === swapEntryB.table.id || swapLoading) return;
    setSwapLoading(true);
    setSwapCertWarnings([]);
    try {
      const intent = {
        table_a: swapEntryA.table.id,
        table_b: swapEntryB.table.id,
        override_certification: swapOverrideCert,
      };
      const operation_key = floorOperationKey(venueId, 'swap', intent);
      const res = await commanderFetch('/api/commander/dealers/swap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          table_a: swapEntryA.table.id,
          table_b: swapEntryB.table.id,
          expected_rotation_a: swapEntryA.rotation.id,
          expected_rotation_b: swapEntryB.rotation.id,
          override_certification: swapOverrideCert,
          operation_key,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const warnings = asArray(apiData(json)?.certification_warnings);
        if (warnings.length > 0) {
          setSwapCertWarnings(warnings);
        }
        setToast({ type: 'error', text: extractErrorMsg(json, `Swap Failed (${res.status})`) });
        return;
      }
      finishFloorOperation(venueId, 'swap');
      setShowSwapPanel(false);
      setSwapOverrideCert(false);
      setSwapCertWarnings([]);
      setReconcileState(null);
      await fetchData();
      setPanelRefreshKey((k) => k + 1);
      broadcastChange('dealers');
      broadcastChange('tables');
      setToast({ type: 'success', text: apiData(json)?.message || 'Dealers Swapped Successfully' });
    } catch (err) {
      console.warn('[DealerRotation] swap error:', err);
      setReconcileState({ status: 'interrupted', actionLabel: 'Dealer Swap' });
      setToast({ type: 'error', text: 'Swap Connection Interrupted. Checking Room State.' });
    } finally {
      setSwapLoading(false);
    }
  };

  const executeUndoPush = async () => {
    if (!undoInfo?.eligible || undoLoading) return;
    setUndoLoading(true);
    try {
      const operation_key = floorOperationKey(venueId, 'undo_push', { pushed_at: undoInfo.pushed_at });
      const res = await commanderFetch('/api/commander/dealers/undo-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          operation_key,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        await fetchData();
        setToast({ type: 'error', text: extractErrorMsg(json, `Undo Push Failed (${res.status})`) });
        return;
      }
      finishFloorOperation(venueId, 'undo_push');
      setShowUndoPreview(false);
      setReconcileState(null);
      await fetchData();
      setPanelRefreshKey((k) => k + 1);
      broadcastChange('dealers');
      broadcastChange('tables');
      setToast({ type: 'success', text: apiData(json)?.message || 'Last Push Undone' });
    } catch (err) {
      console.warn('[DealerRotation] undo push error:', err);
      setReconcileState({ status: 'interrupted', actionLabel: 'Undo Push' });
      setToast({ type: 'error', text: 'Undo Push Connection Interrupted. Checking Room State.' });
    } finally {
      setUndoLoading(false);
    }
  };

  // One-tap relief swap from Break Queue: push relief dealer onto tired dealer's table, then send tired dealer on break
  const executeSwapRelief = async (entry, relief) => {
    if (!entry || !relief || actionLoading) return;
    const tableObj = allPoolTables.find((t) => (
      (entry.current_table_id && String(t.id) === String(entry.current_table_id))
      || (entry.current_table != null && String(t.table_number) === String(entry.current_table))
    ));
    if (!tableObj) {
      await sendOnBreak(entry.dealer_id);
      return;
    }
    await callAction('push', relief.dealer_id, tableObj.id);
    await callAction('break', entry.dealer_id);
  };

  // Fallback break queue computed from loaded rotations if API break_queue hasn't populated yet
  const displayedBreakQueue = useMemo(() => {
    if (breakQueueData.length > 0) return breakQueueData;
    return dealingDealers
      .map((d) => {
        const rot = getActiveRotation(d.id);
        const tInfo = getTableInfo(rot);
        const downs = shiftStatsByDealer[String(d.id)]?.downs || 1;
        const minsSinceStart = minutesSince(rot?.started_at, now);
        return {
          dealer_id: d.id,
          dealer_name: d.name || d.display_name || 'Dealer',
          consecutive_downs: downs,
          minutes_since_last_break: minsSinceStart,
          current_table: tInfo.number,
          current_table_id: tInfo.id,
          current_game_type: tInfo.gameType,
          overdue_for_break: downs >= 4 || minsSinceStart >= 120,
        };
      })
      .sort((a, b) => b.minutes_since_last_break - a.minutes_since_last_break || b.consecutive_downs - a.consecutive_downs);
  }, [breakQueueData, dealingDealers, getActiveRotation, getTableInfo, shiftStatsByDealer, now]);

  const effectiveSuggestedRelief = useMemo(() => {
    if (suggestedRelief) return suggestedRelief;
    if (displayedBreakQueue.length === 0 || availableDealers.length === 0) return null;
    const top = displayedBreakQueue[0];
    const match = availableDealers.find((d) => isDealerCertifiedForGame(d, top.current_game_type)) || availableDealers[0];
    if (!match) return null;
    const lastEnd = shiftStatsByDealer[String(match.id)]?.lastEndedAt || 0;
    return {
      dealer_id: match.id,
      dealer_name: match.name || match.display_name || 'Dealer',
      current_status: match.current_status || 'available',
      idle_minutes: lastEnd && now ? Math.max(0, Math.round((now - lastEnd) / 60000)) : null,
      for_dealer_id: top.dealer_id,
      for_table_number: top.current_table,
      for_table_id: top.current_table_id,
    };
  }, [suggestedRelief, displayedBreakQueue, availableDealers, shiftStatsByDealer, now]);

  const filteredDealingDealers = useMemo(() => {
    if (poolFilter === 'combined') return dealingDealers;
    const allowedIds = new Set(activeTables.map((t) => String(t.id)));
    const allowedNums = new Set(activeTables.map((t) => String(t.table_number)));
    return dealingDealers.filter((d) => {
      const rot = getActiveRotation(d.id);
      const tInfo = getTableInfo(rot);
      return (tInfo.id && allowedIds.has(String(tInfo.id))) || allowedNums.has(String(tInfo.number));
    });
  }, [poolFilter, dealingDealers, activeTables, getActiveRotation, getTableInfo]);

  const executeWithCertCheck = (action, dealer, table) => {
    const gameInfo = getTableGameInfo(table);
    const certified = isDealerCertifiedForGame(dealer, gameInfo.gameType);
    if (!certified) {
      const gLabel = formatGameLabel(gameInfo.gameType);
      requestConfirm(
        `${dealer.name || dealer.display_name} Is Not Certified For ${gLabel} (Table ${table.table_number}). Assign Anyway?`,
        () => callAction(action, dealer.id, table.id),
        { confirmLabel: 'Assign Anyway', cancelLabel: 'Cancel', variant: 'warning' }
      );
      return;
    }
    callAction(action, dealer.id, table.id);
  };

  const pushDealer = (dealer, table) => executeWithCertCheck('push', dealer, table);
  const assignDealer = (dealer, table) => executeWithCertCheck(null, dealer, table);
  const sendOnBreak = (dealerId) => callAction('break', dealerId);
  const returnFromBreak = (dealerId) => callAction('return', dealerId);
  const clockOffDealer = (dealer) => {
    requestConfirm(
      `Clock Off ${dealer.name || dealer.display_name}? Any Active Table Assignment Will End.`,
      () => callAction('clock_off', dealer.id),
      { confirmLabel: 'Clock Off', cancelLabel: 'Cancel', variant: 'danger' }
    );
  };

  // Push String on the page is the panel's Advance Entire String: same handler,
  // same confirm, same request. It never builds its own plan or key.
  const handlePushString = () => {
    if (typeof pushAdvanceRef.current === 'function') pushAdvanceRef.current();
  };
  const handlePushAdvanceState = useCallback((next) => setPushAdvance(next), []);

  /* ─── Loading / Auth Guards ────────────────────────────────── */

  const matchingDealers = availableDealers.filter(dealer =>
    [dealer.name, dealer.display_name, ...(Array.isArray(dealer.certified_games) ? dealer.certified_games : [])]
      .join(' ').toLowerCase().includes(dealerQuery.trim().toLowerCase())
  );

  if (!staff || loading) {
    return (
      <CommanderLayout title="Dealer Rotation" backHref="/commander/dashboard?card=floor">
        <SEOHead title="Commander - Dealer Rotation" description="Club Commander Dealer Rotation Manager" noindex={true} />
        <div style={{ minHeight: '100vh', background: '#040D18', padding: 16 }}>
          <div style={{ maxWidth: 1100, margin: '0 auto' }}>
            <div style={{ background: '#0A1829', height: 22, width: 180, borderRadius: 6, marginBottom: 16 }} />
            <SkeletonDark variant="dealer-rotation" />
          </div>
        </div>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Dealer Rotation" backHref="/commander/dashboard?card=floor">
      <SEOHead title="Commander - Dealer Rotation" description="Club Commander Dealer Rotation Manager" noindex={true} />

      <InlineStyle css={`
        .dr-page { min-height: 100vh; background: #040D18; color: #F2F7FF; font-family: 'Inter', sans-serif; }
        .dr-grid { display: grid; grid-template-columns: minmax(0, 3fr) minmax(290px, 2fr); gap: 0; }
        @media (max-width: 820px) { .dr-grid { grid-template-columns: 1fr; } }

        .dr-grid.dr-idle { grid-template-columns: 1fr; }
        .dr-roster { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); gap: 8px; }
        .dr-roster .dr-side-card { margin: 0; }
        .dr-main { padding: 16px; border-right: 1px solid #2A4560; }
        .dr-sidebar { padding: 16px; }

        .dr-section-title { font-size: 12px; font-weight: 700; color: #9FB3C8; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 10px; display: flex; align-items: center; gap: 6px; }

        .dr-string-bar { background: #0A1829; border: 1px solid #2A4560; border-radius: 14px; padding: 14px 16px; margin-bottom: 16px; }
        .dr-string-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
        .dr-string-pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .dr-string-pill { display: inline-flex; align-items: center; gap: 4px; padding: 6px 10px; border-radius: 8px; background: #040D18; border: 1px solid #2A4560; font-size: 12px; font-weight: 700; color: #F2F7FF; }
        .dr-string-pill.incoming { border-color: rgba(90, 169, 255,0.45); color: #5AA9FF; background: rgba(90, 169, 255,0.08); }
        .dr-string-pill.outgoing { border-color: rgba(34,211,238,0.45); color: #22D3EE; background: rgba(34,211,238,0.08); }

        .dr-card { background: #0A1829; border: 1px solid #2A4560; border-radius: 12px; margin-bottom: 10px; overflow: hidden; transition: border-color 0.2s; }
        .dr-card.warning { border-color: rgba(34, 211, 238, 0.55); }
        .dr-card.overdue { border-color: rgba(239, 68, 68, 0.65); }
        .dr-card-body { padding: 12px 16px; display: flex; align-items: center; gap: 12px; }
        .dr-avatar { width: 44px; height: 44px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 15px; flex-shrink: 0; }
        .dr-avatar.dealing { background: rgba(25, 129, 236, 0.16); color: #86DAFF; }
        .dr-avatar.warning { background: rgba(34, 211, 238, 0.16); color: #22D3EE; }
        .dr-avatar.overdue { background: rgba(239, 68, 68, 0.18); color: #EF4444; }
        .dr-name { font-size: 15px; font-weight: 700; color: #fff; }
        .dr-meta { font-size: 12px; color: #9FB3C8; margin-top: 2px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
        .dr-badge { font-size: 11px; font-weight: 800; padding: 3px 8px; border-radius: 6px; text-transform: uppercase; letter-spacing: 0.4px; margin-left: auto; flex-shrink: 0; }
        .dr-badge.push { background: rgba(34, 211, 238, 0.16); color: #22D3EE; border: 1px solid rgba(34, 211, 238, 0.4); }
        .dr-badge.overdue-badge { background: rgba(239, 68, 68, 0.18); color: #EF4444; border: 1px solid rgba(239, 68, 68, 0.45); }

        .dr-actions { display: flex; border-top: 1px solid #2A4560; }
        .dr-action-btn { flex: 1; min-height: 44px; padding: 10px 8px; font-size: 12px; font-weight: 700; background: none; border: none; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 5px; transition: background 0.15s; }
        .dr-action-btn:not(:last-child) { border-right: 1px solid #2A4560; }
        .dr-action-btn.push-btn { color: #86DAFF; }
        .dr-action-btn.push-btn:hover { background: rgba(25, 129, 236, 0.12); }
        .dr-action-btn.break-btn { color: #22D3EE; }
        .dr-action-btn.break-btn:hover { background: rgba(34, 211, 238, 0.1); }
        .dr-action-btn.off-btn { color: #9FB3C8; }
        .dr-action-btn.off-btn:hover { background: rgba(239, 68, 68, 0.1); color: #EF4444; }

        .dr-push-panel { padding: 12px 16px; border-top: 1px solid #2A4560; background: #040D18; }
        .dr-push-label { font-size: 12px; color: #9FB3C8; margin-bottom: 8px; font-weight: 600; }
        .dr-push-tables { display: flex; flex-wrap: wrap; gap: 6px; }
        .dr-push-table { padding: 8px 12px; border-radius: 8px; font-size: 12px; font-weight: 700; cursor: pointer; border: 1px solid #2A4560; background: #0A1829; color: #F2F7FF; transition: all 0.15s; display: inline-flex; align-items: center; gap: 4px; }
        .dr-push-table:hover { border-color: #1981EC; color: #86DAFF; background: rgba(25, 129, 236, 0.12); }
        .dr-push-table.unassigned { border-color: rgba(34,211,238,0.5); }
        .dr-push-table.uncertified { border-color: rgba(239,68,68,0.5); }
        .dr-push-table.current { opacity: 0.35; cursor: default; }
        .dr-push-cancel { padding: 8px 12px; border-radius: 8px; font-size: 12px; font-weight: 600; cursor: pointer; border: 1px solid #2A4560; background: #132A42; color: #BDD0E2; }

        .dr-side-card { background: #0A1829; border: 1px solid #2A4560; border-radius: 12px; padding: 12px; margin-bottom: 8px; }
        .dr-side-card.break-card { border-color: rgba(34, 211, 238, 0.35); }

        .dr-warning-box { background: rgba(34, 211, 238, 0.08); border: 1px solid rgba(34, 211, 238, 0.35); border-radius: 12px; padding: 12px 14px; margin-bottom: 16px; }
        .dr-warning-title { font-size: 13px; font-weight: 700; color: #22D3EE; display: flex; align-items: center; gap: 6px; }
        .dr-warning-detail { font-size: 12px; color: #BDD0E2; margin-top: 4px; }

        .dr-history-toggle { background: #0A1829; border: 1px solid #2A4560; border-radius: 10px; padding: 10px 14px; color: #BDD0E2; font-size: 13px; font-weight: 600; cursor: pointer; display: flex; align-items: center; gap: 6px; margin-top: 16px; width: 100%; justify-content: center; }
        .dr-history-toggle:hover { border-color: #1981EC; color: #fff; }

        .dr-timeline { margin-top: 10px; background: #0A1829; border: 1px solid #2A4560; border-radius: 10px; padding: 10px 14px; }
        .dr-timeline-item { display: flex; align-items: flex-start; gap: 10px; padding: 6px 0; font-size: 12px; color: #9FB3C8; border-bottom: 1px solid #132A42; }
        .dr-timeline-item:last-child { border-bottom: none; }
        .dr-timeline-dot { width: 7px; height: 7px; border-radius: 50%; background: #1981EC; margin-top: 5px; flex-shrink: 0; }
        .dr-timeline-text b { color: #F2F7FF; }

        .dr-empty { text-align: center; padding: 18px; color: #9FB3C8; font-size: 13px; }
      `} />

      <div className="dr-page">
        <PageBar
          title="Dealer Rotation"
          summary="Manage Live Poker Room Dealer Rotations. Use Push String To Rotate Every Active Dealer Forward One Table, Cycle The Last Dealer To Break, And Bring The Longest-Resting Available Dealer Onto Table 1. Certification Checks Warn Before Assigning An Uncertified Dealer."
          status={loadError ? 'Rotation Status Unavailable' : `${dealingDealers.length} Dealing · ${breakDealers.length} Break · ${availableDealers.length} Available${unassignedTables.length > 0 ? ` · ${unassignedTables.length} Open Table${unassignedTables.length > 1 ? 's' : ''}` : ''}`}
          className="px-4 py-2 border-b border-[#2A4560]"
        >
          <div className="flex items-center gap-2 ml-auto flex-wrap">
            <SatinButton
              variant="secondary"
              onClick={openSwapModal}
              disabled={swappableTables.length < 2}
              className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <ArrowRightLeft className="w-4 h-4" /> Swap Dealers
            </SatinButton>
            <SatinButton
              variant={undoInfo?.eligible ? 'primary' : 'secondary'}
              onClick={() => setShowUndoPreview((prev) => !prev)}
              disabled={!undoInfo?.eligible || undoLoading}
              aria-pressed={showUndoPreview}
              className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Undo2 className="w-4 h-4" /> Undo Last Push
            </SatinButton>
            <SatinChip
              selected={chimeEnabled}
              onClick={handleToggleChime}
              className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              aria-label="Toggle 30-Minute Down Audio Chime"
            >
              {chimeEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              <span>{chimeEnabled ? 'Down Chime On' : 'Down Chime Off'}</span>
            </SatinChip>
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => {
                playGentleDownChime(true);
                setToast({ type: 'success', text: 'Played 30-Minute Down Test Chime' });
              }}
              className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1"
            >
              <Volume2 className="w-3.5 h-3.5" /> Test Chime
            </SatinButton>
            <button
              type="button"
              onClick={() => setShowFairnessOptimizer((prev) => !prev)}
              aria-pressed={showFairnessOptimizer}
              className={`px-3 py-2 rounded-lg text-xs font-semibold border min-h-[44px] inline-flex items-center gap-1.5 transition-colors ${
                showFairnessOptimizer
                  ? 'bg-[#132A42] border-[#1981EC] text-[#86DAFF]'
                  : 'bg-[#0A1829] border-[#2A4560] text-[#22D3EE] hover:border-[#22D3EE]'
              }`}
            >
              <Scale className="w-4 h-4" /> Fairness Optimizer
            </button>
            <Link
              href="/commander/dealers"
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-[#0A1829] border border-[#2A4560] text-[#BDD0E2] hover:text-white hover:border-[#1981EC] min-h-[44px] inline-flex items-center gap-1.5"
            >
              <Users className="w-4 h-4" /> Dealer Roster
            </Link>
            <button
              type="button"
              onClick={() => {
                fetchData();
                setPanelRefreshKey((k) => k + 1);
              }}
              aria-label="Refresh Rotations"
              className="w-11 h-11 rounded-lg bg-[#0A1829] border border-[#2A4560] text-[#BDD0E2] hover:text-white inline-flex items-center justify-center"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </PageBar>

        <FloorDataStatus lastGood={lastGood} onRetry={() => fetchData()} />
        {reconcileState && (
          <div
            role="status"
            style={{
              margin: '12px 16px 0',
              padding: '12px 16px',
              borderRadius: 12,
              background: reconcileState.status === 'confirmed' ? 'rgba(90,169,255,0.14)' : 'rgba(34,211,238,0.12)',
              border: `1px solid ${reconcileState.status === 'confirmed' ? 'rgba(90,169,255,0.45)' : 'rgba(34,211,238,0.45)'}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, color: reconcileState.status === 'confirmed' ? '#86DAFF' : '#22D3EE' }}>
              {reconcileState.status === 'confirmed' ? <CheckCircle2 size={16} /> : <WifiOff size={16} />}
              <span>
                {reconcileState.status === 'confirmed'
                  ? 'Connection Restored - Rotation State Confirmed'
                  : 'Connection Interrupted - Confirming Whether Action Landed...'}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={async () => {
                  setReconcileState((prev) => (prev ? { ...prev, status: 'reconciling' } : null));
                  const ok = await fetchData();
                  setPanelRefreshKey((k) => k + 1);
                  if (ok) setReconcileState(null);
                }}
                className="min-h-[44px] px-3 text-xs font-bold"
              >
                Reconcile Now
              </SatinButton>
              {reconcileState.status === 'confirmed' && (
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setReconcileState(null)}
                  className="min-h-[44px] px-3 text-xs font-bold"
                >
                  Dismiss
                </SatinButton>
              )}
            </div>
          </div>
        )}
        {loadError ? (
          <div style={{ padding: 16 }}>
            <LoadError message={loadError} onRetry={() => fetchData()} />
          </div>
        ) : (
          <>
            <div style={{ padding: '16px 16px 0 16px' }}>
              {focusedTable && (
                <p className="text-sm mb-2" role="status">
                  <span className="font-bold text-[#86DAFF]">Table {focusedTable.table_number}</span> · {getDealerOnTable(focusedTable)?.name || "Needs A Dealer"} · Highlighted In The Push String Below
                </p>
              )}
              <PushStringPanel
                venueId={venueId}
                requestConfirm={requestConfirm}
                refreshKey={panelRefreshKey}
                focusTableId={focusedTable ? focusedTable.id : null}
                advanceRef={pushAdvanceRef}
                onAdvanceStateChange={handlePushAdvanceState}
                onRotated={() => {
                  fetchData();
                  setToast({ type: 'success', text: 'Dealer Push String Advanced' });
                }}
              />
            </div>
            {showUndoPreview && undoInfo?.eligible && (
              <div style={{ padding: '16px 16px 0 16px' }}>
                <SatinPanel as="section" depth="raised" aria-label="Undo Last Push Preview" style={{ padding: 16 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 800, color: '#86DAFF' }}>
                      <Undo2 size={16} />
                      <span>Undo Last Push Preview</span>
                      <span style={{ fontSize: 12, fontWeight: 700, color: '#22D3EE' }}>
                        ({Math.max(1, Math.ceil((undoInfo.seconds_remaining || 0) / 60))}m Left In 5-Min Window)
                      </span>
                    </div>
                    <SatinButton variant="ghost" size="sm" onClick={() => setShowUndoPreview(false)} className="min-h-[44px] px-3 text-xs font-bold">
                      Cancel
                    </SatinButton>
                  </div>
                  <p style={{ fontSize: 12, color: '#BDD0E2', margin: '0 0 10px' }}>
                    Reverting The Last Push Will Restore These Exact Dealer Assignments:
                  </p>
                  {asArray(undoInfo.preview_moves).length > 0 ? (
                    <ul style={{ margin: '0 0 12px', paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, color: '#F2F7FF', fontWeight: 600 }}>
                      {asArray(undoInfo.preview_moves).map((mv, idx) => (
                        <li key={`${mv.dealer_id || idx}-${mv.table_number || idx}`}>{mv.label}</li>
                      ))}
                    </ul>
                  ) : (
                    <p style={{ fontSize: 12, color: '#9FB3C8', margin: '0 0 12px' }}>No Assignments Listed To Restore.</p>
                  )}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <SatinButton
                      variant="danger"
                      onClick={executeUndoPush}
                      disabled={undoLoading}
                      className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Undo2 size={14} />
                      {undoLoading ? 'Undoing Push...' : 'Confirm Undo Push'}
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      onClick={() => setShowUndoPreview(false)}
                      disabled={undoLoading}
                      className="min-h-[44px] px-4 text-xs font-bold"
                    >
                      Keep Current Rotation
                    </SatinButton>
                  </div>
                </SatinPanel>
              </div>
            )}
            {showFairnessOptimizer && (
              <div style={{ padding: '16px 16px 0 16px' }}>
                <DealerFairnessOptimizerPanel
                  venueId={venueId}
                  requestConfirm={requestConfirm}
                  refreshKey={panelRefreshKey}
                  onClose={() => setShowFairnessOptimizer(false)}
                  onApplied={(msg) => {
                    fetchData();
                    setPanelRefreshKey((k) => k + 1);
                    setToast({ type: 'success', text: msg || 'Fair Rotation Applied' });
                  }}
                />
              </div>
            )}

            {/* Cash / Tournament / Combined Pool Filter Tabs */}
            <div style={{ padding: '14px 16px 0 16px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }} role="group" aria-label="Dealer Pool Filter">
              <SatinChip
                selected={poolFilter === 'cash'}
                onClick={() => setPoolFilter('cash')}
                className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Users className="w-3.5 h-3.5" />
                <span>Cash Pool ({cashActiveTables.length})</span>
              </SatinChip>
              <SatinChip
                selected={poolFilter === 'tournament'}
                onClick={() => setPoolFilter('tournament')}
                className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Trophy className="w-3.5 h-3.5" />
                <span>Tournament Pool ({tournamentActiveTables.length})</span>
              </SatinChip>
              <SatinChip
                selected={poolFilter === 'combined'}
                onClick={() => setPoolFilter('combined')}
                className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                <span>Combined Pool ({allPoolTables.length})</span>
              </SatinChip>
            </div>
            <div className={`dr-grid${activeTables.length || dealingDealers.length ? '' : ' dr-idle'}`}>

            {/* ── LEFT: Push String + Currently Dealing ── */}
            <div className="dr-main">

              {/* One-Tap Push String Bar */}
              {orderedStringTables.length > 0 && (
                <div className="dr-string-bar">
                  <div className="dr-string-top">
                    <div>
                      <div className="dr-section-title" style={{ marginBottom: 2 }}>
                        <ArrowRightLeft style={{ width: 14, height: 14, color: '#86DAFF' }} /> Rotation String ({orderedStringTables.length} Tables)
                      </div>
                      <div style={{ fontSize: 12, color: '#9FB3C8' }}>
                        {nextIncomingDealer ? `Next In: ${nextIncomingDealer.name}` : 'No Available Dealer Waiting'}
                        {lastStringDealer ? ` · To Break: ${lastStringDealer.name}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <button
                        type="button"
                        onClick={handlePushString}
                        disabled={!pushAdvance.canAdvance}
                        style={{
                          minHeight: 44, padding: '0 16px', borderRadius: 8, fontSize: 13, fontWeight: 700,
                          background: 'linear-gradient(135deg, #1981EC, #0A4AA8)',
                          border: 'none', color: '#fff', cursor: pushAdvance.canAdvance ? 'pointer' : 'not-allowed',
                          display: 'inline-flex', alignItems: 'center', gap: 6,
                          opacity: pushAdvance.canAdvance ? 1 : 0.6,
                        }}
                      >
                        <Play style={{ width: 14, height: 14 }} />
                        {pushAdvance.advancing ? 'Pushing...' : 'Push String'}
                      </button>
                    </div>
                  </div>

                  {pushAdvance.block && pushAdvance.block.code !== 'loading' && (
                    <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-[#BDD0E2]" style={{ marginBottom: 10 }}>
                      <span>{pushAdvance.block.text}</span>
                      {pushAdvance.block.actions.map((item) => (item.href ? (
                        <Link
                          key={item.label}
                          href={item.href}
                          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#1981EC] bg-[#040D18] px-3 text-xs font-bold text-[#86DAFF] hover:bg-[#132A42]"
                        >
                          {item.label}
                        </Link>
                      ) : (
                        <button
                          key={item.label}
                          type="button"
                          onClick={() => {
                            fetchData();
                            setPanelRefreshKey((k) => k + 1);
                          }}
                          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#1981EC] bg-[#040D18] px-3 text-xs font-bold text-[#86DAFF] hover:bg-[#132A42]"
                        >
                          {item.label}
                        </button>
                      )))}
                    </div>
                  )}

                  <div className="dr-string-pills">
                    <span className="dr-string-pill incoming">
                      In: {nextIncomingDealer ? nextIncomingDealer.name.split(' ')[0] : 'Open'}
                    </span>
                    {orderedStringTables.map((tbl) => {
                      const d = getDealerOnTable(tbl);
                      return (
                        <div key={tbl.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <ArrowRight style={{ width: 12, height: 12, color: '#9FB3C8' }} />
                          <span className="dr-string-pill">
                            <span>T{tbl.table_number}</span>
                            {isTournamentTable(tbl) && (
                              <span style={{ color: '#22D3EE', fontSize: 10, fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                                <Trophy style={{ width: 10, height: 10 }} /> Tmt
                              </span>
                            )}
                            <span style={{ color: '#86DAFF', fontWeight: 500 }}>
                              {d ? `(${d.name.split(' ')[0]})` : '(Open)'}
                            </span>
                          </span>
                        </div>
                      );
                    })}
                    <ArrowRight style={{ width: 12, height: 12, color: '#9FB3C8' }} />
                    <span className="dr-string-pill outgoing">
                      Break{lastStringDealer ? `: ${lastStringDealer.name.split(' ')[0]}` : ''}
                    </span>
                  </div>
                </div>
              )}

              {/* Unassigned tables warning */}
              {unassignedTables.length > 0 && (
                <div className="dr-warning-box">
                  <div className="dr-warning-title">
                    <AlertTriangle style={{ width: 16, height: 16 }} />
                    {unassignedTables.length} Active Table{unassignedTables.length > 1 ? 's' : ''} Without A Dealer
                  </div>
                  <div className="dr-warning-detail">
                    Tables: {unassignedTables.map(t => `T${t.table_number}`).join(', ')}
                  </div>
                </div>
              )}

              <div className="dr-section-title">
                <Users style={{ width: 14, height: 14 }} /> At Table ({filteredDealingDealers.length})
              </div>

              {filteredDealingDealers.length === 0 ? (
                <div className="dr-empty">
                  <strong>No Dealers At Tables</strong>
                  <p>{activeTables.length ? 'Choose An Available Dealer And Assign A Table.' : 'Open A Game To Add A Table To The Rotation.'}</p>
                  {activeTables.length === 0 && <Link className="inline-flex mt-2 rounded-lg bg-[#0C55C0] px-4 py-3 text-white" href="/commander/open-game">Open Cash Game</Link>}
                </div>
              ) : (
                filteredDealingDealers.map(dealer => {
                  const rotation = getActiveRotation(dealer.id);
                  const tableInfo = getTableInfo(rotation);
                  const mins = minutesSince(rotation?.started_at, now);
                  const isWarning = mins >= PUSH_WARNING && mins < PUSH_THRESHOLD;
                  const isOverdue = mins >= PUSH_THRESHOLD;
                  const isLoading = actionLoading === dealer.id;
                  const downsCount = shiftStatsByDealer[String(dealer.id)]?.downs || 1;
                  const cardClass = `dr-card ${isOverdue ? 'overdue' : isWarning ? 'warning' : ''}`;
                  const avatarClass = `dr-avatar ${isOverdue ? 'overdue' : isWarning ? 'warning' : 'dealing'}`;
                  const certMismatch = !isDealerCertifiedForGame(dealer, tableInfo.gameType);

                  return (
                    <div key={dealer.id} className={cardClass}>
                      <div className="dr-card-body">
                        <div className={avatarClass}>T{tableInfo.number}</div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="dr-name">{dealer.name || dealer.display_name}</div>
                          <div className="dr-meta">
                            {tableInfo.gameType && <span>{formatGameLabel(tableInfo.gameType)}</span>}
                            {tableInfo.stakes && <span>{tableInfo.stakes}</span>}
                            <span style={{ color: isOverdue ? '#EF4444' : isWarning ? '#22D3EE' : '#BDD0E2', fontWeight: 700 }}>
                              {mins}m Down
                            </span>
                            <span>· {downsCount} {downsCount === 1 ? 'Down' : 'Downs'} Today</span>
                            {rotation?.started_at && (
                              <span>· Since {formatClientTime(rotation.started_at, { hour: 'numeric', minute: '2-digit' })}</span>
                            )}
                          </div>
                          {certMismatch && (
                            <div style={{ fontSize: 12, color: '#22D3EE', marginTop: 4, display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
                              <ShieldAlert style={{ width: 13, height: 13 }} /> Not Certified For {formatGameLabel(tableInfo.gameType)}
                            </div>
                          )}
                        </div>
                        {isOverdue && <span className="dr-badge overdue-badge">Push Due</span>}
                        {isWarning && !isOverdue && <span className="dr-badge push">Push Soon</span>}
                      </div>

                      {pushTarget === dealer.id ? (
                        <div className="dr-push-panel">
                          <div className="dr-push-label">Push {dealer.name} To Table:</div>
                          <div className="dr-push-tables">
                            {activeTables.map(t => {
                              const isCurrent = (tableInfo.id && String(t.id) === String(tableInfo.id))
                                || String(t.table_number) === String(tableInfo.number);
                              const gInfo = getTableGameInfo(t);
                              const certified = isDealerCertifiedForGame(dealer, gInfo.gameType);
                              const needsDealer = !isTableAssigned(t);
                              return (
                                <button
                                  type="button"
                                  key={t.id}
                                  className={`dr-push-table ${isCurrent ? 'current' : ''} ${needsDealer ? 'unassigned' : ''} ${!certified ? 'uncertified' : ''}`}
                                  disabled={isCurrent || isLoading}
                                  onClick={() => !isCurrent && pushDealer(dealer, t)}
                                >
                                  <span>T{t.table_number}</span>
                                  {gInfo.gameType && (
                                    <span style={{ color: '#9FB3C8', fontWeight: 500 }}>{formatGameLabel(gInfo.gameType)}</span>
                                  )}
                                  {!certified && <ShieldAlert style={{ width: 12, height: 12, color: '#EF4444' }} />}
                                </button>
                              );
                            })}
                            <button type="button" className="dr-push-cancel" onClick={() => setPushTarget(null)}>Cancel</button>
                          </div>
                        </div>
                      ) : (
                        <div className="dr-actions">
                          <button type="button" className="dr-action-btn push-btn" onClick={() => setPushTarget(dealer.id)} disabled={isLoading}>
                            <ArrowRightLeft style={{ width: 14, height: 14 }} /> Push
                          </button>
                          <button type="button" className="dr-action-btn break-btn" onClick={() => sendOnBreak(dealer.id)} disabled={isLoading}>
                            <Coffee style={{ width: 14, height: 14 }} /> Break
                          </button>
                          <button type="button" className="dr-action-btn off-btn" onClick={() => clockOffDealer(dealer)} disabled={isLoading}>
                            <Power style={{ width: 14, height: 14 }} /> Clock Off
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {/* ── Rotation History Toggle ── */}
              <button type="button" className="dr-history-toggle" onClick={() => setShowHistory(!showHistory)}>
                <History style={{ width: 14, height: 14 }} />
                Rotation History ({history.length})
                {showHistory ? <ChevronUp style={{ width: 14, height: 14 }} /> : <ChevronDown style={{ width: 14, height: 14 }} />}
              </button>

              {showHistory && history.length > 0 && (
                <div className="dr-timeline">
                  {history.slice(0, 30).map(r => {
                    const dealerName = r.commander_dealers?.name || r.dealer_name || 'Unknown';
                    const tableNum = r.commander_tables?.table_number ?? r.table_number ?? '?';
                    const mins = durationMinutes(r.started_at, r.ended_at);
                    return (
                      <div key={r.id} className="dr-timeline-item">
                        <div className="dr-timeline-dot" />
                        <div className="dr-timeline-text">
                          <b>{dealerName}</b> · Table {tableNum}
                          {' · '}{formatClientTime(r.started_at, { hour: 'numeric', minute: '2-digit' })}
                          {' – '}{formatClientTime(r.ended_at, { hour: 'numeric', minute: '2-digit' })}
                          {' '}({mins}m)
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              {showHistory && history.length === 0 && (
                <div className="dr-empty" style={{ marginTop: 8 }}>No Rotation History Yet Today</div>
              )}
            </div>

            {/* ── RIGHT SIDEBAR ── */}
            <div className="dr-sidebar">

              {/* Break Queue & Relief Planner */}
              <SatinPanel as="section" depth="raised" aria-label="Break Queue And Relief Planner" style={{ padding: 14, marginBottom: 18 }}>
                <div className="dr-section-title" style={{ marginBottom: 8 }}>
                  <Clock style={{ width: 14, height: 14, color: '#22D3EE' }} /> Break Queue &amp; Relief Planner ({displayedBreakQueue.length})
                </div>
                {effectiveSuggestedRelief && (
                  <div style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'rgba(90,169,255,0.1)',
                    border: '1px solid rgba(90,169,255,0.35)',
                    marginBottom: 10,
                    fontSize: 12,
                    color: '#BDD0E2',
                  }}>
                    <div style={{ fontWeight: 700, color: '#86DAFF' }}>
                      Suggested Relief: {effectiveSuggestedRelief.dealer_name}
                    </div>
                    <div style={{ marginTop: 2 }}>
                      {effectiveSuggestedRelief.idle_minutes != null
                        ? `Idle ${effectiveSuggestedRelief.idle_minutes}m · `
                        : ''}
                      Ready For Table {effectiveSuggestedRelief.for_table_number ?? '?'}
                    </div>
                  </div>
                )}
                {displayedBreakQueue.length === 0 ? (
                  <div className="dr-empty" style={{ fontSize: 12, padding: 10 }}>No Active Dealers In Break Queue</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {displayedBreakQueue.slice(0, 6).map((bq, idx) => (
                      <SatinPanel key={bq.dealer_id || idx} depth="row" style={{ padding: 10 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {idx + 1}. {bq.dealer_name} {bq.current_table != null ? `· T${bq.current_table}` : ''}
                            </div>
                            <div style={{ fontSize: 11, color: '#9FB3C8', marginTop: 2 }}>
                              {bq.consecutive_downs} Consecutive {bq.consecutive_downs === 1 ? 'Down' : 'Downs'} · {bq.minutes_since_last_break}m Since Break
                            </div>
                          </div>
                          {bq.overdue_for_break && (
                            <span style={{
                              display: 'inline-flex', alignItems: 'center', gap: 4,
                              padding: '3px 7px', borderRadius: 6, fontSize: 10, fontWeight: 800,
                              background: 'rgba(239,68,68,0.18)', color: '#FCA5A5',
                              border: '1px solid rgba(239,68,68,0.45)', flexShrink: 0,
                            }}>
                              <AlertTriangle size={11} /> Break Overdue
                            </span>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            disabled={actionLoading === bq.dealer_id}
                            onClick={() => sendOnBreak(bq.dealer_id)}
                            className="flex-1 min-h-[44px] px-2.5 text-xs font-bold inline-flex items-center justify-center gap-1"
                          >
                            <Coffee size={13} /> Send On Break
                          </SatinButton>
                          {effectiveSuggestedRelief && (
                            <SatinButton
                              variant="primary"
                              size="sm"
                              disabled={Boolean(actionLoading)}
                              onClick={() => executeSwapRelief(bq, effectiveSuggestedRelief)}
                              className="flex-1 min-h-[44px] px-2.5 text-xs font-bold inline-flex items-center justify-center gap-1"
                            >
                              <ArrowRightLeft size={13} /> Swap Relief
                            </SatinButton>
                          )}
                        </div>
                      </SatinPanel>
                    ))}
                  </div>
                )}
              </SatinPanel>

              {/* On Break */}
              <div className="dr-section-title">
                <Coffee style={{ width: 14, height: 14, color: '#22D3EE' }} /> On Break ({breakDealers.length})
              </div>
              {breakDealers.length === 0 ? (
                <div className="dr-empty" style={{ fontSize: 12, padding: 12 }}>No Dealers On Break</div>
              ) : (
                breakDealers.map(d => {
                  const downsCount = shiftStatsByDealer[String(d.id)]?.downs || 0;
                  return (
                    <div key={d.id} className="dr-side-card break-card">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div style={{ width: 34, height: 34, borderRadius: '50%', background: 'rgba(34,211,238,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          <Coffee style={{ width: 16, height: 16, color: '#22D3EE' }} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#fff' }}>{d.name || d.display_name}</div>
                          <div style={{ fontSize: 12, color: '#22D3EE' }}>
                            {d.break_started_at ? `${minutesSince(d.break_started_at, now)}m On Break` : 'On Break'}
                            {` · ${downsCount} ${downsCount === 1 ? 'Down' : 'Downs'}`}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                        <button
                          type="button"
                          onClick={() => returnFromBreak(d.id)}
                          disabled={actionLoading === d.id}
                          style={{
                            flex: 1, minHeight: 44, borderRadius: 8, fontSize: 12, fontWeight: 700,
                            background: 'rgba(90, 169, 255,0.16)', color: '#5AA9FF', border: '1px solid rgba(90, 169, 255,0.4)',
                            cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
                          }}
                        >
                          <RotateCcw style={{ width: 13, height: 13 }} /> Return
                        </button>
                        <button
                          type="button"
                          onClick={() => clockOffDealer(d)}
                          disabled={actionLoading === d.id}
                          style={{
                            minHeight: 44, padding: '0 12px', borderRadius: 8, fontSize: 12, fontWeight: 600,
                            background: '#040D18', color: '#9FB3C8', border: '1px solid #2A4560',
                            cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
                          }}
                        >
                          <Power style={{ width: 13, height: 13 }} /> Off
                        </button>
                      </div>
                    </div>
                  );
                })
              )}

              {/* Available */}
              <div className="dr-section-title" style={{ marginTop: 20 }}>
                <CheckCircle2 style={{ width: 14, height: 14, color: '#5AA9FF' }} /> Available ({availableDealers.length})
              </div>
              <input type="search" aria-label="Find Available Dealers" placeholder="Find Dealer Or Game" value={dealerQuery} onChange={event => setDealerQuery(event.target.value)} className="w-full mb-3 rounded-lg border border-[#445E77] bg-[#091a2a] px-3 py-2 text-white" />
              {matchingDealers.length === 0 ? (
                <div className="dr-empty" style={{ fontSize: 12, padding: 12 }}>{dealerQuery ? 'No Matching Dealers' : 'No Dealers Available'}</div>
              ) : (
                <div className="dr-roster">{matchingDealers.map(d => {
                  const downsCount = shiftStatsByDealer[String(d.id)]?.downs || 0;
                  const isPicking = assignTarget === d.id;
                  return (
                    <div key={d.id} className="dr-side-card">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#5AA9FF', flexShrink: 0 }} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>{d.name || d.display_name}</div>
                          <div style={{ fontSize: 12, color: '#9FB3C8', marginTop: 2 }}>
                            {downsCount} {downsCount === 1 ? 'Down' : 'Downs'} Today
                            {Array.isArray(d.certified_games) && d.certified_games.length > 0
                              ? ` · ${d.certified_games.map(g => String(g).toUpperCase()).join(', ')}`
                              : ''}
                          </div>
                        </div>
                      </div>

                      {isPicking ? (
                        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #2A4560' }}>
                          <div className="dr-push-label">Select Exact Table:</div>
                          <div className="dr-push-tables">
                            {activeTables.map(t => {
                              const gInfo = getTableGameInfo(t);
                              const certified = isDealerCertifiedForGame(d, gInfo.gameType);
                              const needsDealer = !isTableAssigned(t);
                              return (
                                <button
                                  type="button"
                                  key={t.id}
                                  className={`dr-push-table ${needsDealer ? 'unassigned' : ''} ${!certified ? 'uncertified' : ''}`}
                                  disabled={actionLoading === d.id}
                                  onClick={() => assignDealer(d, t)}
                                >
                                  <span>T{t.table_number}</span>
                                  {needsDealer && <span style={{ color: '#22D3EE', fontSize: 11 }}>Open</span>}
                                  {!certified && <ShieldAlert style={{ width: 12, height: 12, color: '#EF4444' }} />}
                                </button>
                              );
                            })}
                            <button type="button" className="dr-push-cancel" onClick={() => setAssignTarget(null)}>Cancel</button>
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                          {activeTables.length > 0 && (
                            <button
                              type="button"
                              data-focus="assign-dealer"
                              onClick={() => {
                                if (focusedTable || unassignedTables.length === 1) {
                                  assignDealer(d, focusedTable || unassignedTables[0]);
                                } else {
                                  setAssignTarget(d.id);
                                }
                              }}
                              disabled={actionLoading === d.id}
                              style={{
                                flex: 1, minHeight: 44, borderRadius: 8, fontSize: 12, fontWeight: 700,
                                background: 'rgba(25,129,236,0.16)', color: '#86DAFF', border: '1px solid rgba(25,129,236,0.4)',
                                cursor: 'pointer',
                              }}
                            >
                              {focusedTable ? `Assign To T${focusedTable.table_number}` : unassignedTables.length === 1
                                ? `Assign To T${unassignedTables[0].table_number}`
                                : 'Assign Table'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => sendOnBreak(d.id)}
                            disabled={actionLoading === d.id}
                            style={{
                              minHeight: 44, padding: '0 12px', borderRadius: 8, fontSize: 12, fontWeight: 600,
                              background: '#040D18', color: '#22D3EE', border: '1px solid #2A4560', cursor: 'pointer',
                            }}
                          >
                            Break
                          </button>
                          <button
                            type="button"
                            onClick={() => clockOffDealer(d)}
                            disabled={actionLoading === d.id}
                            style={{
                              minHeight: 44, padding: '0 12px', borderRadius: 8, fontSize: 12, fontWeight: 600,
                              background: '#040D18', color: '#9FB3C8', border: '1px solid #2A4560', cursor: 'pointer',
                            }}
                          >
                            Off
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}</div>
              )}

              {/* Off Duty (Collapsible) */}
              {offDutyDealers.length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <button
                    type="button"
                    onClick={() => setShowOffDuty(!showOffDuty)}
                    style={{
                      width: '100%', minHeight: 44, padding: '8px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700,
                      background: '#0A1829', border: '1px solid #2A4560', color: '#9FB3C8',
                      cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    }}
                  >
                    <span>Off Duty ({offDutyDealers.length})</span>
                    {showOffDuty ? <ChevronUp style={{ width: 14, height: 14 }} /> : <ChevronDown style={{ width: 14, height: 14 }} />}
                  </button>
                  {showOffDuty && (
                    <div style={{ marginTop: 8 }}>
                      {offDutyDealers.map(d => (
                        <div key={d.id} className="dr-side-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontSize: 13, color: '#9FB3C8', fontWeight: 600 }}>{d.name || d.display_name}</span>
                          <button
                            type="button"
                            onClick={() => returnFromBreak(d.id)}
                            disabled={actionLoading === d.id}
                            style={{
                              minHeight: 44, padding: '0 12px', borderRadius: 8, fontSize: 12, fontWeight: 700,
                              background: 'rgba(90, 169, 255,0.16)', color: '#5AA9FF', border: '1px solid rgba(90, 169, 255,0.4)',
                              cursor: 'pointer',
                            }}
                          >
                            Clock On
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Shift Summary */}
              <div style={{ marginTop: 20, padding: 14, background: '#0A1829', border: '1px solid #2A4560', borderRadius: 12 }}>
                <div className="dr-section-title" style={{ marginBottom: 8 }}>
                  <Clock style={{ width: 14, height: 14 }} /> Shift Summary
                </div>
                <div style={{ fontSize: 13, color: '#9FB3C8', lineHeight: 1.9 }}>
                  <div>Active Tables: <b style={{ color: '#F2F7FF' }}>{activeTables.length}</b></div>
                  <div>Total Downs Today: <b style={{ color: '#F2F7FF' }}>{history.length + rotations.length}</b></div>
                  <div>Avg Time At Table: <b style={{ color: '#F2F7FF' }}>
                    {dealingDealers.length > 0
                      ? `${Math.round(dealingDealers.reduce((sum, d) => sum + minutesSince(getActiveRotation(d.id)?.started_at, now), 0) / dealingDealers.length)}m`
                      : '--'}
                  </b></div>
                </div>
              </div>
            </div>
          </div>
          </>
        )}
      </div>

      {/* Swap Two Dealers Modal Sheet */}
      {showSwapPanel && (
        <div
          onClick={() => !swapLoading && setShowSwapPanel(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 9000,
            background: 'rgba(4, 13, 24, 0.78)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: 16,
          }}
        >
          <SatinPanel
            as="section"
            depth="raised"
            role="region"
            aria-label="Swap Two Dealers"
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: 480, padding: 20 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
                <ArrowRightLeft size={18} color="#86DAFF" />
                <span>Swap Two Dealers</span>
              </div>
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setShowSwapPanel(false)}
                disabled={swapLoading}
                aria-label="Close Swap Dealers Modal"
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center"
              >
                <X size={16} />
              </SatinButton>
            </div>

            {swappableTables.length < 2 ? (
              <p style={{ fontSize: 13, color: '#9FB3C8', margin: '0 0 14px' }}>
                At Least Two Active Tables With Assigned Dealers Are Needed To Swap.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <label htmlFor="swap-table-a" style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
                    Table A
                  </label>
                  <select
                    id="swap-table-a"
                    value={swapTableA}
                    onChange={(e) => {
                      setSwapTableA(e.target.value);
                      setSwapCertWarnings([]);
                      setSwapOverrideCert(false);
                    }}
                    style={{
                      width: '100%', minHeight: 44, padding: '0 12px', borderRadius: 8,
                      background: '#040D18', border: '1px solid #3A5873', color: '#F2F7FF',
                      fontSize: 13, fontWeight: 600,
                    }}
                  >
                    {swappableTables.map((item) => (
                      <option key={item.table.id} value={item.table.id}>
                        Table {item.table.table_number} - {item.dealer.name}{item.gameType ? ` (${formatGameLabel(item.gameType)})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="swap-table-b" style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
                    Table B
                  </label>
                  <select
                    id="swap-table-b"
                    value={swapTableB}
                    onChange={(e) => {
                      setSwapTableB(e.target.value);
                      setSwapCertWarnings([]);
                      setSwapOverrideCert(false);
                    }}
                    style={{
                      width: '100%', minHeight: 44, padding: '0 12px', borderRadius: 8,
                      background: '#040D18', border: '1px solid #3A5873', color: '#F2F7FF',
                      fontSize: 13, fontWeight: 600,
                    }}
                  >
                    {swappableTables.map((item) => (
                      <option key={item.table.id} value={item.table.id}>
                        Table {item.table.table_number} - {item.dealer.name}{item.gameType ? ` (${formatGameLabel(item.gameType)})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                {swapEntryA && swapEntryB && swapEntryA.table.id !== swapEntryB.table.id && (
                  <SatinPanel depth="inset" style={{ padding: 12 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: '#9FB3C8', marginBottom: 6, textTransform: 'uppercase' }}>
                      Swap Preview
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF', lineHeight: 1.7 }}>
                      <div>{swapEntryA.dealer.name} (T{swapEntryA.table.table_number}) → Table {swapEntryB.table.table_number}</div>
                      <div>{swapEntryB.dealer.name} (T{swapEntryB.table.table_number}) → Table {swapEntryA.table.table_number}</div>
                    </div>
                  </SatinPanel>
                )}

                {swapEntryA && swapEntryB && swapEntryA.table.id === swapEntryB.table.id && (
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#F87171' }}>
                    Choose Two Different Tables To Swap.
                  </div>
                )}

                {swapCertWarnings.length > 0 && (
                  <div role="alert" style={{
                    padding: 12, borderRadius: 10,
                    background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.45)',
                    fontSize: 12, color: '#FCA5A5',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, marginBottom: 6 }}>
                      <ShieldAlert size={14} /> Certification Warning
                    </div>
                    <ul style={{ margin: '0 0 8px', paddingLeft: 18 }}>
                      {swapCertWarnings.map((w, idx) => (
                        <li key={idx}>{w.message}</li>
                      ))}
                    </ul>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', minHeight: 44, color: '#F2F7FF', fontWeight: 700 }}>
                      <input
                        type="checkbox"
                        checked={swapOverrideCert}
                        onChange={(e) => setSwapOverrideCert(e.target.checked)}
                        style={{ width: 18, height: 18 }}
                      />
                      <span>Override Game Certification As Supervisor</span>
                    </label>
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <SatinButton
                    variant="primary"
                    onClick={executeSwapDealers}
                    disabled={swapLoading || !swapEntryA || !swapEntryB || swapEntryA.table.id === swapEntryB.table.id || (swapCertWarnings.length > 0 && !swapOverrideCert)}
                    className="flex-1 min-h-[44px] px-4 text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    <ArrowRightLeft size={14} />
                    {swapLoading ? 'Swapping...' : 'Confirm Dealer Swap'}
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    onClick={() => setShowSwapPanel(false)}
                    disabled={swapLoading}
                    className="min-h-[44px] px-4 text-xs font-bold"
                  >
                    Cancel
                  </SatinButton>
                </div>
              </div>
            )}
          </SatinPanel>
        </div>
      )}

      <ConfirmDialog />

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#5AA9FF' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{
              background: 'none', border: 'none', color: '#fff',
              cursor: 'pointer', padding: 0, marginLeft: 8, display: 'flex', alignItems: 'center',
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </CommanderLayout>
  );
}
