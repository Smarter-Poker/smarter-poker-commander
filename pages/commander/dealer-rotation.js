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
  Volume2, VolumeX, Undo2, Trophy
} from 'lucide-react';
import dynamic from 'next/dynamic';
const SkeletonDark = dynamic(() => import('../../src/components/ui/SkeletonDark'), { ssr: false });
const PushStringPanel = dynamic(() => import('../../src/components/commander/dealers/PushStringPanel'), { ssr: false });
const DealerFairnessOptimizerPanel = dynamic(() => import('../../src/components/commander/dealers/DealerFairnessOptimizerPanel'), { ssr: false });
const DealerRotationModals = dynamic(() => import('../../src/components/commander/dealers/DealerRotationModals'), { ssr: false });
const FloorQuickJumpBar = dynamic(() => import('../../src/components/commander/floor/FloorQuickJumpBar'), { ssr: false });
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
import {
  computeDealerWorkload,
  evaluatePushStringCertifications,
  buildCertifiedPushAdjustment,
  isDealerCertifiedForGame,
  formatDealerGameLabel,
} from '../../src/lib/commander/dealerPushPreview';
import {
  useFloorWriteRecovery,
  FloorWriteRecoveryBanner,
  isNetworkInterruptionError,
} from '../../src/lib/commander/floorReconnectRecovery';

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

const formatGameLabel = formatDealerGameLabel;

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
  const [showCertPreview, setShowCertPreview] = useState(false);
  const [certActionLoading, setCertActionLoading] = useState(false);
  const [chimeEnabled, setChimeEnabled] = useState(false);
  const [roomPushInterval, setRoomPushInterval] = useState(PUSH_THRESHOLD);
  const chimedRotationsRef = useRef(new Set());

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

  // Shared write-recovery hook for interrupted push / swap / undo network writes
  const writeRecovery = useFloorWriteRecovery({
    onReconcile: async () => {
      const ok = await fetchData();
      setPanelRefreshKey((k) => k + 1);
      if (ok) {
        return {
          confirmed: false,
          message: 'Connection Restored - Review Rotation Or Tap Retry Action',
        };
      }
      return { confirmed: false };
    },
  });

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

  // Wave 3: Per-dealer workload metrics + pre-push certification evaluation & one-tap adjustments
  const dealerWorkload = useMemo(
    () => computeDealerWorkload([...rotations, ...history], dealers, now || Date.now()),
    [rotations, history, dealers, now]
  );

  const tableGameMap = useMemo(() => {
    const map = {};
    for (const tbl of allPoolTables) {
      if (!tbl) continue;
      const gInfo = getTableGameInfo(tbl);
      if (tbl.id != null) map[String(tbl.id)] = gInfo.gameType;
      if (tbl.table_number != null) map[String(tbl.table_number)] = gInfo.gameType;
    }
    return map;
  }, [allPoolTables, getTableGameInfo]);

  const dealersById = useMemo(() => {
    const map = {};
    for (const d of dealers) {
      if (d && d.id != null) map[String(d.id)] = d;
    }
    return map;
  }, [dealers]);

  const previewStringSlots = useMemo(() => (
    orderedStringTables.map((tbl) => {
      const rot = rotations.find((r) => (
        (r.table_id && String(r.table_id) === String(tbl.id))
        || (r.commander_tables?.id && String(r.commander_tables.id) === String(tbl.id))
        || ((r.commander_tables?.table_number ?? r.table_number) != null
          && String(r.commander_tables?.table_number ?? r.table_number) === String(tbl.table_number))
      ));
      const d = getDealerOnTable(tbl);
      const gInfo = getTableGameInfo(tbl);
      return {
        table_id: tbl.id,
        table_number: tbl.table_number,
        rotation_id: rot?.id || null,
        dealer_id: d?.id || null,
        dealer_name: d?.name || d?.display_name || null,
        game_type: gInfo.gameType,
      };
    })
  ), [orderedStringTables, rotations, getDealerOnTable, getTableGameInfo]);

  const pushCertEvaluation = useMemo(
    () => evaluatePushStringCertifications(previewStringSlots, nextIncomingDealer, tableGameMap, dealersById),
    [previewStringSlots, nextIncomingDealer, tableGameMap, dealersById]
  );

  const pushCertAdjustments = useMemo(
    () => buildCertifiedPushAdjustment(
      pushCertEvaluation.mismatches,
      previewStringSlots,
      availableDealers,
      tableGameMap,
      dealersById
    ),
    [pushCertEvaluation, previewStringSlots, availableDealers, tableGameMap, dealersById]
  );

  /* ─── Actions ──────────────────────────────────────────────── */

  const callAction = async (action, dealerId, tableId = null, extraPayload = {}) => {
    if (actionLoading) return false;
    setActionLoading(dealerId);
    let opKey = null;
    try {
      const body = { venue_id: venueId, dealer_id: dealerId || undefined, table_id: tableId || undefined,
        action: action || undefined, ...extraPayload };
      if (!Object.prototype.hasOwnProperty.call(extraPayload, 'expected_rotation')) {
        body.expected_rotation = getActiveRotation(dealerId)?.id || null;
      }
      if (tableId && !Object.prototype.hasOwnProperty.call(extraPayload, 'expected_target_rotation')) {
        const table = tables.find(row => row.id === tableId);
        body.expected_target_rotation = rotations.find(row => (row.table_id || row.commander_tables?.id) === tableId ||
          (table && String(row.table_number ?? row.commander_tables?.table_number) === String(table.table_number)))?.id || null;
      }
      if (!Object.prototype.hasOwnProperty.call(extraPayload, 'expected_status')) {
        const dealer = dealers.find(row => String(row.id) === String(dealerId));
        if (dealer) body.expected_status = dealer.current_status ?? null;
      }
      opKey = floorOperationKey(venueId, 'dealer', body);
      body.request_id = opKey;
      const res = await commanderFetch('/api/commander/dealers/rotations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const msg = extractErrorMsg(json, `Action Failed (${res.status})`);
        setToast({ type: 'error', text: msg });
        return false;
      }
      finishFloorOperation(venueId, 'dealer');
      setPushTarget(null);
      setAssignTarget(null);
      await fetchData();
      setPanelRefreshKey((k) => k + 1);
      broadcastChange('dealers');
      broadcastChange('tables');
      const payload = apiData(json);
      writeRecovery.clear();
      setToast({ type: 'success', text: payload.message || 'Rotation Updated' });
      return true;
    } catch (err) {
      console.warn(`[DealerRotation] ${action} error:`, err);
      if (isNetworkInterruptionError(err) || err) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Dealer Rotation Update',
          operationKey: opKey,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: { kind: 'rotation', action, dealerId, tableId, extraPayload },
        });
      }
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
      return false;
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

  const openSwapModal = (prefillA = '', prefillB = '') => {
    const validPrefill = typeof prefillA === 'string' && prefillA && typeof prefillB === 'string' && prefillB;
    setSwapCertWarnings([]);
    setSwapOverrideCert(false);
    if (validPrefill) {
      setSwapTableA(prefillA);
      setSwapTableB(prefillB);
    } else if (swappableTables.length >= 2) {
      setSwapTableA(String(swappableTables[0].table.id));
      setSwapTableB(String(swappableTables[1].table.id));
    } else {
      setSwapTableA('');
      setSwapTableB('');
    }
    setShowSwapPanel(true);
  };

  const executeSwapDealers = async (overrideParams = null) => {
    const tAId = overrideParams?.tableAId || swapEntryA?.table?.id || null;
    const tBId = overrideParams?.tableBId || swapEntryB?.table?.id || null;
    const rotAId = overrideParams?.rotationAId ?? swapEntryA?.rotation?.id ?? null;
    const rotBId = overrideParams?.rotationBId ?? swapEntryB?.rotation?.id ?? null;
    const useOverrideCert = typeof overrideParams?.overrideCert === 'boolean'
      ? overrideParams.overrideCert
      : swapOverrideCert;

    if (!tAId || !tBId || String(tAId) === String(tBId) || swapLoading) return false;
    setSwapLoading(true);
    setSwapCertWarnings([]);
    let opKey = null;
    try {
      const intent = {
        table_a: tAId,
        table_b: tBId,
        override_certification: useOverrideCert,
      };
      opKey = floorOperationKey(venueId, 'swap', intent);
      const res = await commanderFetch('/api/commander/dealers/swap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          table_a: tAId,
          table_b: tBId,
          ...(rotAId ? { expected_rotation_a: rotAId } : {}),
          ...(rotBId ? { expected_rotation_b: rotBId } : {}),
          override_certification: useOverrideCert,
          operation_key: opKey,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const warnings = asArray(apiData(json)?.certification_warnings);
        if (warnings.length > 0) {
          setSwapTableA(String(tAId));
          setSwapTableB(String(tBId));
          setSwapCertWarnings(warnings);
          setShowSwapPanel(true);
        }
        setToast({ type: 'error', text: extractErrorMsg(json, `Swap Failed (${res.status})`) });
        return false;
      }
      finishFloorOperation(venueId, 'swap');
      setShowSwapPanel(false);
      setShowCertPreview(false);
      setSwapOverrideCert(false);
      setSwapCertWarnings([]);
      writeRecovery.clear();
      await fetchData();
      setPanelRefreshKey((k) => k + 1);
      broadcastChange('dealers');
      broadcastChange('tables');
      setToast({ type: 'success', text: apiData(json)?.message || 'Dealers Swapped Successfully' });
      return true;
    } catch (err) {
      console.warn('[DealerRotation] swap error:', err);
      if (isNetworkInterruptionError(err) || err) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Dealer Swap',
          operationKey: opKey,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: {
            kind: 'swap',
            tableAId: tAId,
            tableBId: tBId,
            rotationAId: rotAId,
            rotationBId: rotBId,
            overrideCert: useOverrideCert,
          },
        });
      }
      setToast({ type: 'error', text: 'Swap Connection Interrupted. Checking Room State.' });
      return false;
    } finally {
      setSwapLoading(false);
    }
  };

  const applyCertAdjustment = async (adjustment) => {
    if (!adjustment || certActionLoading) return;
    setCertActionLoading(true);
    try {
      if (adjustment.type === 'swap_tables') {
        await executeSwapDealers({
          tableAId: adjustment.tableAId,
          tableBId: adjustment.tableBId,
          rotationAId: adjustment.rotationAId,
          rotationBId: adjustment.rotationBId,
          overrideCert: false,
        });
      } else if (adjustment.type === 'assign_relief') {
        const ok = await callAction('push', adjustment.reliefDealerId, adjustment.targetTableId);
        if (ok) setShowCertPreview(false);
      }
    } finally {
      setCertActionLoading(false);
    }
  };

  const executeUndoPush = async () => {
    if (!undoInfo?.eligible || undoLoading) return false;
    setUndoLoading(true);
    let opKey = null;
    try {
      opKey = floorOperationKey(venueId, 'undo_push', { pushed_at: undoInfo.pushed_at });
      const res = await commanderFetch('/api/commander/dealers/undo-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          operation_key: opKey,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        await fetchData();
        setToast({ type: 'error', text: extractErrorMsg(json, `Undo Push Failed (${res.status})`) });
        return false;
      }
      finishFloorOperation(venueId, 'undo_push');
      setShowUndoPreview(false);
      writeRecovery.clear();
      await fetchData();
      setPanelRefreshKey((k) => k + 1);
      broadcastChange('dealers');
      broadcastChange('tables');
      setToast({ type: 'success', text: apiData(json)?.message || 'Last Push Undone' });
      return true;
    } catch (err) {
      console.warn('[DealerRotation] undo push error:', err);
      if (isNetworkInterruptionError(err) || err) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Undo Last Push',
          operationKey: opKey,
          message: 'Connection Interrupted - Confirming Whether Action Landed...',
          meta: { kind: 'undo_push' },
        });
      }
      setToast({ type: 'error', text: 'Undo Push Connection Interrupted. Checking Room State.' });
      return false;
    } finally {
      setUndoLoading(false);
    }
  };

  const handleRetryInterruptedWrite = async (pending) => {
    const meta = pending?.meta;
    if (!meta) {
      await writeRecovery.reconcileNow();
      return;
    }
    if (meta.kind === 'swap') {
      await executeSwapDealers(meta);
    } else if (meta.kind === 'undo_push') {
      await executeUndoPush();
    } else if (meta.kind === 'rotation') {
      await callAction(meta.action, meta.dealerId, meta.tableId, meta.extraPayload || {});
    } else {
      await writeRecovery.reconcileNow();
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
    const pushed = await callAction('push', relief.dealer_id, tableObj.id);
    if (!pushed) return;
    // Step 1 ended the relieved dealer's active rotation and transitioned them to 'available'
    await callAction('break', entry.dealer_id, null, {
      expected_rotation: null,
      expected_status: 'available',
    });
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
        .dr-page { min-height: 100vh; background: var(--sd-surface-base, #040D18); color: var(--sd-text, #F2F7FF); font-family: 'Inter', sans-serif; }
        .dr-grid { display: grid; grid-template-columns: minmax(0, 3fr) minmax(290px, 2fr); gap: 0; }
        @media (max-width: 820px) { .dr-grid { grid-template-columns: 1fr; } }

        .dr-grid.dr-idle { grid-template-columns: 1fr; }
        .dr-roster { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); gap: 8px; }
        .dr-roster .dr-side-card { margin: 0; }
        .dr-main { padding: 16px; border-right: 1px solid var(--sd-border, #2A4560); }
        .dr-sidebar { padding: 16px; }

        .dr-section-title { font-size: 12px; font-weight: 700; color: var(--sd-muted, #9FB3C8); text-transform: uppercase; letter-spacing: 1px; margin-bottom: 10px; display: flex; align-items: center; gap: 6px; }

        .dr-string-bar { background: var(--sd-surface, #0A1829); border: 1px solid var(--sd-border, #2A4560); border-radius: 14px; padding: 14px 16px; margin-bottom: 16px; }
        .dr-string-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
        .dr-string-pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .dr-string-pill { display: inline-flex; align-items: center; gap: 4px; padding: 6px 10px; border-radius: 8px; background: var(--sd-surface-base, #040D18); border: 1px solid var(--sd-border, #2A4560); font-size: 12px; font-weight: 700; color: var(--sd-text, #F2F7FF); }
        .dr-string-pill.incoming { border-color: rgba(16, 84, 174, 0.45); color: var(--sd-text, #F2F7FF); background: rgba(16, 84, 174, 0.08); }
        .dr-string-pill.outgoing { border-color: rgba(16, 84, 174, 0.45); color: var(--sd-text, #F2F7FF); background: rgba(16, 84, 174, 0.08); }

        .dr-card { background: var(--sd-surface, #0A1829); border: 1px solid var(--sd-border, #2A4560); border-radius: 12px; margin-bottom: 10px; overflow: hidden; transition: border-color 0.2s; }
        .dr-card.warning { border-color: rgba(16, 84, 174, 0.55); }
        .dr-card.overdue { border-color: rgba(239, 68, 68, 0.65); }
        .dr-card-body { padding: 12px 16px; display: flex; align-items: center; gap: 12px; }
        .dr-avatar { width: 44px; height: 44px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 15px; flex-shrink: 0; }
        .dr-avatar.dealing { background: rgba(16, 84, 174, 0.16); color: var(--sd-text, #F2F7FF); }
        .dr-avatar.warning { background: rgba(16, 84, 174, 0.16); color: var(--sd-text, #F2F7FF); }
        .dr-avatar.overdue { background: rgba(239, 68, 68, 0.18); color: var(--sd-danger-ink, #EF4444); }
        .dr-name { font-size: 15px; font-weight: 700; color: var(--sd-text, #fff); }
        .dr-meta { font-size: 12px; color: var(--sd-muted, #9FB3C8); margin-top: 2px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
        .dr-badge { font-size: 11px; font-weight: 800; padding: 3px 8px; border-radius: 6px; text-transform: uppercase; letter-spacing: 0.4px; margin-left: auto; flex-shrink: 0; }
        .dr-badge.push { background: rgba(16, 84, 174, 0.16); color: var(--sd-text, #F2F7FF); border: 1px solid rgba(16, 84, 174, 0.4); }
        .dr-badge.overdue-badge { background: rgba(239, 68, 68, 0.18); color: var(--sd-danger-ink, #EF4444); border: 1px solid rgba(239, 68, 68, 0.45); }

        .dr-actions { display: flex; border-top: 1px solid var(--sd-border, #2A4560); }
        .dr-action-btn { flex: 1; min-height: 44px; padding: 10px 8px; font-size: 12px; font-weight: 700; background: none; border: none; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 5px; transition: background 0.15s; }
        .dr-action-btn:not(:last-child) { border-right: 1px solid var(--sd-border, #2A4560); }
        .dr-action-btn.push-btn { color: var(--sd-text, #F2F7FF); }
        .dr-action-btn.push-btn:hover { background: rgba(16, 84, 174, 0.12); }
        .dr-action-btn.break-btn { color: var(--sd-text, #F2F7FF); }
        .dr-action-btn.break-btn:hover { background: rgba(16, 84, 174, 0.1); }
        .dr-action-btn.off-btn { color: var(--sd-muted, #9FB3C8); }
        .dr-action-btn.off-btn:hover { background: rgba(239, 68, 68, 0.1); color: var(--sd-danger-ink, #EF4444); }

        .dr-push-panel { padding: 12px 16px; border-top: 1px solid var(--sd-border, #2A4560); background: var(--sd-surface-base, #040D18); }
        .dr-push-label { font-size: 12px; color: var(--sd-muted, #9FB3C8); margin-bottom: 8px; font-weight: 600; }
        .dr-push-tables { display: flex; flex-wrap: wrap; gap: 6px; }
        .dr-push-table { padding: 8px 12px; border-radius: 8px; font-size: 12px; font-weight: 700; cursor: pointer; border: 1px solid var(--sd-border, #2A4560); background: var(--sd-surface, #0A1829); color: var(--sd-text, #F2F7FF); transition: all 0.15s; display: inline-flex; align-items: center; gap: 4px; }
        .dr-push-table:hover { border-color: #1054AE; color: var(--sd-text, #F2F7FF); background: rgba(16, 84, 174, 0.12); }
        .dr-push-table.unassigned { border-color: rgba(16, 84, 174, 0.5); }
        .dr-push-table.uncertified { border-color: rgba(239, 68, 68, 0.5); }
        .dr-push-table.current { opacity: 0.35; cursor: default; }
        .dr-push-cancel { padding: 8px 12px; border-radius: 8px; font-size: 12px; font-weight: 600; cursor: pointer; border: 1px solid var(--sd-border, #2A4560); background: var(--sd-surface-elevated, #132A42); color: var(--sd-silver, #BDD0E2); }

        .dr-side-card { background: var(--sd-surface, #0A1829); border: 1px solid var(--sd-border, #2A4560); border-radius: 12px; padding: 12px; margin-bottom: 8px; }
        .dr-side-card.break-card { border-color: rgba(16, 84, 174, 0.35); }

        .dr-warning-box { background: rgba(16, 84, 174, 0.08); border: 1px solid rgba(16, 84, 174, 0.35); border-radius: 12px; padding: 12px 14px; margin-bottom: 16px; }
        .dr-warning-title { font-size: 13px; font-weight: 700; color: var(--sd-text, #F2F7FF); display: flex; align-items: center; gap: 6px; }
        .dr-warning-detail { font-size: 12px; color: var(--sd-silver, #BDD0E2); margin-top: 4px; }

        .dr-history-toggle { background: var(--sd-surface, #0A1829); border: 1px solid var(--sd-border, #2A4560); border-radius: 10px; padding: 10px 14px; color: var(--sd-silver, #BDD0E2); font-size: 13px; font-weight: 600; cursor: pointer; display: flex; align-items: center; gap: 6px; margin-top: 16px; width: 100%; justify-content: center; }
        .dr-history-toggle:hover { border-color: #1054AE; color: var(--sd-text, #fff); }

        .dr-timeline { margin-top: 10px; background: var(--sd-surface, #0A1829); border: 1px solid var(--sd-border, #2A4560); border-radius: 10px; padding: 10px 14px; }
        .dr-timeline-item { display: flex; align-items: flex-start; gap: 10px; padding: 6px 0; font-size: 12px; color: var(--sd-muted, #9FB3C8); border-bottom: 1px solid var(--sd-border, #132A42); }
        .dr-timeline-item:last-child { border-bottom: none; }
        .dr-timeline-dot { width: 7px; height: 7px; border-radius: 50%; background: #1054AE; margin-top: 5px; flex-shrink: 0; }
        .dr-timeline-text b { color: var(--sd-text, #F2F7FF); }

        .dr-empty { text-align: center; padding: 18px; color: var(--sd-muted, #9FB3C8); font-size: 13px; }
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
              onClick={() => openSwapModal()}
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
            <SatinButton variant="primary"
              type="button"
              onClick={() => setShowFairnessOptimizer((prev) => !prev)}
              aria-pressed={showFairnessOptimizer}
              className={`px-3 py-2 rounded-lg text-xs font-semibold border min-h-[44px] inline-flex items-center gap-1.5 transition-colors ${
                showFairnessOptimizer
                  ? 'border-[#1054AE] text-[#F2F7FF]'
                  : 'border-[#2A4560] text-[#F2F7FF] hover:border-[#1054AE]'
              }`}
            >
              <Scale className="w-4 h-4" /> Fairness Optimizer
            </SatinButton>
            <Link
              href="/commander/dealers"
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-[#0A1829] border border-[#2A4560] text-[#BDD0E2] hover:text-white hover:border-[#1054AE] min-h-[44px] inline-flex items-center gap-1.5"
            >
              <Users className="w-4 h-4" /> Dealer Roster
            </Link>
            <SatinButton variant="secondary"
              type="button"
              onClick={() => {
                fetchData();
                setPanelRefreshKey((k) => k + 1);
              }}
              aria-label="Refresh Rotations"
              className="w-11 h-11 rounded-lg border border-[#2A4560] text-[#BDD0E2] hover:text-white inline-flex items-center justify-center"
            >
              <RefreshCw className="w-4 h-4" />
            </SatinButton>
          </div>
        </PageBar>

        <FloorDataStatus lastGood={lastGood} onRetry={() => fetchData()} />
        {writeRecovery.state && (
          <div style={{ padding: '12px 16px 0' }}>
            <FloorWriteRecoveryBanner
              state={writeRecovery.state}
              onRetry={handleRetryInterruptedWrite}
              onDismiss={writeRecovery.dismiss}
            />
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
                  <span className="font-bold text-[#F2F7FF]">Table {focusedTable.table_number}</span> · {getDealerOnTable(focusedTable)?.name || "Needs A Dealer"} · Highlighted In The Push String Below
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
            {(showSwapPanel || (showUndoPreview && undoInfo?.eligible) || showCertPreview) && (
              <DealerRotationModals
                showUndoPreview={showUndoPreview}
                undoInfo={undoInfo}
                undoLoading={undoLoading}
                onCloseUndoPreview={() => setShowUndoPreview(false)}
                onExecuteUndoPush={executeUndoPush}
                showSwapPanel={showSwapPanel}
                swappableTables={swappableTables}
                swapTableA={swapTableA}
                swapTableB={swapTableB}
                swapEntryA={swapEntryA}
                swapEntryB={swapEntryB}
                swapOverrideCert={swapOverrideCert}
                swapCertWarnings={swapCertWarnings}
                swapLoading={swapLoading}
                onChangeSwapTableA={(val) => {
                  setSwapTableA(val);
                  setSwapCertWarnings([]);
                  setSwapOverrideCert(false);
                }}
                onChangeSwapTableB={(val) => {
                  setSwapTableB(val);
                  setSwapCertWarnings([]);
                  setSwapOverrideCert(false);
                }}
                onChangeSwapOverrideCert={setSwapOverrideCert}
                onExecuteSwapDealers={() => executeSwapDealers()}
                onCloseSwapPanel={() => setShowSwapPanel(false)}
                showCertPreview={showCertPreview}
                pushCertEvaluation={pushCertEvaluation}
                pushCertAdjustments={pushCertAdjustments}
                certActionLoading={certActionLoading || swapLoading || Boolean(actionLoading)}
                onApplyCertAdjustment={applyCertAdjustment}
                onOpenPrefilledSwap={(adj) => {
                  setShowCertPreview(false);
                  openSwapModal(adj.tableAId, adj.tableBId);
                }}
                onCloseCertPreview={() => setShowCertPreview(false)}
              />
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
                        <ArrowRightLeft style={{ width: 14, height: 14, color: '#F2F7FF' }} /> Rotation String ({orderedStringTables.length} Tables)
                      </div>
                      <div style={{ fontSize: 12, color: '#9FB3C8' }}>
                        {nextIncomingDealer ? `Next In: ${nextIncomingDealer.name}` : 'No Available Dealer Waiting'}
                        {lastStringDealer ? ` · To Break: ${lastStringDealer.name}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <SatinButton variant="primary"
                        type="button"
                        onClick={handlePushString}
                        disabled={!pushAdvance.canAdvance}
                        style={{ minHeight: 44, padding: '0 16px', borderRadius: 8, fontSize: 13, fontWeight: 700, border: 'none', color: '#fff', cursor: pushAdvance.canAdvance ? 'pointer' : 'not-allowed', display: 'inline-flex', alignItems: 'center', gap: 6, opacity: pushAdvance.canAdvance ? 1 : 0.6 }}
                      >
                        <Play style={{ width: 14, height: 14 }} />
                        {pushAdvance.advancing ? 'Pushing...' : 'Push String'}
                      </SatinButton>
                    </div>
                  </div>

                  {pushAdvance.block && pushAdvance.block.code !== 'loading' && (
                    <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-[#BDD0E2]" style={{ marginBottom: 10 }}>
                      <span>{pushAdvance.block.text}</span>
                      {pushAdvance.block.actions.map((item) => (item.href ? (
                        <Link
                          key={item.label}
                          href={item.href}
                          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#1054AE] bg-[#040D18] px-3 text-xs font-bold text-[#F2F7FF] hover:bg-[#132A42]"
                        >
                          {item.label}
                        </Link>
                      ) : (
                        <SatinButton variant="primary"
                          key={item.label}
                          type="button"
                          onClick={() => {
                            fetchData();
                            setPanelRefreshKey((k) => k + 1);
                          }}
                          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#1054AE] px-3 text-xs font-bold text-[#F2F7FF] hover:bg-[#132A42]"
                        >
                          {item.label}
                        </SatinButton>
                      )))}
                    </div>
                  )}

                  {/* Pre-Push Certification Warning Banner */}
                  {pushCertEvaluation.hasMismatches && (
                    <SatinPanel
                      depth="inset"
                      role="alert"
                      aria-label="Pre-Push Certification Warning"
                      style={{
                        padding: '12px 14px',
                        marginBottom: 12,
                        border: '1px solid rgba(239,68,68,0.5)',
                        background: 'rgba(239,68,68,0.1)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, color: '#FCA5A5', textTransform: 'uppercase', letterSpacing: 0.4 }}>
                            <ShieldAlert size={14} />
                            <span>Pre-Push Certification Warning ({pushCertEvaluation.mismatchCount})</span>
                          </div>
                          <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 3 }}>
                            {pushCertEvaluation.mismatches.map((m, idx) => (
                              <div key={`${m.targetTableId || idx}-${m.dealerId || idx}`} style={{ fontSize: 12, fontWeight: 600, color: '#F2F7FF' }}>
                                {m.message}
                              </div>
                            ))}
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
                          {pushCertAdjustments[0] ? (
                            <SatinButton
                              variant="primary"
                              size="sm"
                              disabled={certActionLoading || swapLoading || Boolean(actionLoading)}
                              onClick={() => applyCertAdjustment(pushCertAdjustments[0])}
                              className="min-h-[44px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
                            >
                              <ArrowRightLeft size={14} />
                              <span>{certActionLoading || swapLoading ? 'Swapping...' : pushCertAdjustments[0].buttonLabel}</span>
                            </SatinButton>
                          ) : (
                            <SatinButton
                              variant="primary"
                              size="sm"
                              disabled={swappableTables.length < 2}
                              onClick={() => openSwapModal()}
                              className="min-h-[44px] px-3.5 text-xs font-bold inline-flex items-center gap-1.5"
                            >
                              <ArrowRightLeft size={14} />
                              <span>Swap To Certified Dealer</span>
                            </SatinButton>
                          )}
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            onClick={() => setShowCertPreview(true)}
                            className="min-h-[44px] px-3 text-xs font-bold"
                          >
                            Preview Certs
                          </SatinButton>
                        </div>
                      </div>
                    </SatinPanel>
                  )}

                  <div className="dr-string-pills">
                    <span className="dr-string-pill incoming">
                      In: {nextIncomingDealer ? nextIncomingDealer.name.split(' ')[0] : 'Open'}
                    </span>
                    {orderedStringTables.map((tbl) => {
                      const d = getDealerOnTable(tbl);
                      const wl = d ? dealerWorkload[String(d.id)] : null;
                      return (
                        <div key={tbl.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <ArrowRight style={{ width: 12, height: 12, color: '#9FB3C8' }} />
                          <span className="dr-string-pill" style={{ flexWrap: 'wrap' }}>
                            <span>T{tbl.table_number}</span>
                            {isTournamentTable(tbl) && (
                              <span style={{ color: '#F2F7FF', fontSize: 10, fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                                <Trophy style={{ width: 10, height: 10 }} /> Tmt
                              </span>
                            )}
                            <span style={{ color: '#F2F7FF', fontWeight: 500 }}>
                              {d ? `(${d.name.split(' ')[0]})` : '(Open)'}
                            </span>
                            {d && wl && (
                              <>
                                <span
                                  style={{
                                    padding: '2px 6px',
                                    borderRadius: 5,
                                    background: '#132A42',
                                    border: '1px solid #2A4560',
                                    color: '#BDD0E2',
                                    fontSize: 10,
                                    fontWeight: 700,
                                  }}
                                >
                                  {wl.downsToday} {wl.downsToday === 1 ? 'Down' : 'Downs'} Today
                                </span>
                                <span
                                  style={{
                                    padding: '2px 6px',
                                    borderRadius: 5,
                                    background: wl.overdueForBreak ? 'rgba(239,68,68,0.18)' : 'rgba(16,84,174,0.12)',
                                    border: `1px solid ${wl.overdueForBreak ? 'rgba(239,68,68,0.45)' : 'rgba(16,84,174,0.35)'}`,
                                    color: wl.overdueForBreak ? '#FCA5A5' : '#F2F7FF',
                                    fontSize: 10,
                                    fontWeight: 700,
                                  }}
                                >
                                  {wl.minutesSinceLastBreak}m Since Break
                                </span>
                              </>
                            )}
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
                  const downsCount = dealerWorkload[String(dealer.id)]?.downsToday ?? shiftStatsByDealer[String(dealer.id)]?.downs ?? 1;
                  const sinceBreakMins = dealerWorkload[String(dealer.id)]?.minutesSinceLastBreak ?? mins;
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
                            <span style={{ color: isOverdue ? '#EF4444' : isWarning ? '#F2F7FF' : '#BDD0E2', fontWeight: 700 }}>
                              {mins}m Down
                            </span>
                            <span>· {downsCount} {downsCount === 1 ? 'Down' : 'Downs'} Today</span>
                            <span style={{ color: sinceBreakMins >= 120 ? '#FCA5A5' : '#F2F7FF', fontWeight: 600 }}>
                              · {sinceBreakMins}m Since Break
                            </span>
                            {rotation?.started_at && (
                              <span>· Since {formatClientTime(rotation.started_at, { hour: 'numeric', minute: '2-digit' })}</span>
                            )}
                          </div>
                          {certMismatch && (
                            <div style={{ fontSize: 12, color: '#F2F7FF', marginTop: 4, display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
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
                  <Clock style={{ width: 14, height: 14, color: '#F2F7FF' }} /> Break Queue &amp; Relief Planner ({displayedBreakQueue.length})
                </div>
                {effectiveSuggestedRelief && (
                  <div style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'rgba(16, 84, 174,0.1)',
                    border: '1px solid rgba(16, 84, 174,0.35)',
                    marginBottom: 10,
                    fontSize: 12,
                    color: '#BDD0E2',
                  }}>
                    <div style={{ fontWeight: 700, color: '#F2F7FF' }}>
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
                <Coffee style={{ width: 14, height: 14, color: '#F2F7FF' }} /> On Break ({breakDealers.length})
              </div>
              {breakDealers.length === 0 ? (
                <div className="dr-empty" style={{ fontSize: 12, padding: 12 }}>No Dealers On Break</div>
              ) : (
                breakDealers.map(d => {
                  const downsCount = shiftStatsByDealer[String(d.id)]?.downs || 0;
                  return (
                    <div key={d.id} className="dr-side-card break-card">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div style={{ width: 34, height: 34, borderRadius: '50%', background: 'rgba(16, 84, 174,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          <Coffee style={{ width: 16, height: 16, color: '#F2F7FF' }} />
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#fff' }}>{d.name || d.display_name}</div>
                          <div style={{ fontSize: 12, color: '#F2F7FF' }}>
                            {d.break_started_at ? `${minutesSince(d.break_started_at, now)}m On Break` : 'On Break'}
                            {` · ${downsCount} ${downsCount === 1 ? 'Down' : 'Downs'}`}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                        <SatinButton variant="primary"
                          type="button"
                          onClick={() => returnFromBreak(d.id)}
                          disabled={actionLoading === d.id}
                          style={{ flex: 1, minHeight: 44, borderRadius: 8, fontSize: 12, fontWeight: 700, color: '#F2F7FF', border: '1px solid rgba(16, 84, 174,0.4)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}
                        >
                          <RotateCcw style={{ width: 13, height: 13 }} /> Return
                        </SatinButton>
                        <SatinButton variant="secondary"
                          type="button"
                          onClick={() => clockOffDealer(d)}
                          disabled={actionLoading === d.id}
                          style={{ minHeight: 44, padding: '0 12px', borderRadius: 8, fontSize: 12, fontWeight: 600, color: '#9FB3C8', border: '1px solid #2A4560', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}
                        >
                          <Power style={{ width: 13, height: 13 }} /> Off
                        </SatinButton>
                      </div>
                    </div>
                  );
                })
              )}

              {/* Available */}
              <div className="dr-section-title" style={{ marginTop: 20 }}>
                <CheckCircle2 style={{ width: 14, height: 14, color: '#F2F7FF' }} /> Available ({availableDealers.length})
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
                        <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#1054AE', flexShrink: 0 }} />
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
                                  {needsDealer && <span style={{ color: '#F2F7FF', fontSize: 11 }}>Open</span>}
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
                            <SatinButton variant="primary"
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
                              style={{ flex: 1, minHeight: 44, borderRadius: 8, fontSize: 12, fontWeight: 700, color: '#F2F7FF', border: '1px solid rgba(16, 84, 174,0.4)', cursor: 'pointer' }}
                            >
                              {focusedTable ? `Assign To T${focusedTable.table_number}` : unassignedTables.length === 1
                                ? `Assign To T${unassignedTables[0].table_number}`
                                : 'Assign Table'}
                            </SatinButton>
                          )}
                          <SatinButton variant="secondary"
                            type="button"
                            onClick={() => sendOnBreak(d.id)}
                            disabled={actionLoading === d.id}
                            style={{ minHeight: 44, padding: '0 12px', borderRadius: 8, fontSize: 12, fontWeight: 600, color: '#F2F7FF', border: '1px solid #2A4560', cursor: 'pointer' }}
                          >
                            Break
                          </SatinButton>
                          <SatinButton variant="secondary"
                            type="button"
                            onClick={() => clockOffDealer(d)}
                            disabled={actionLoading === d.id}
                            style={{ minHeight: 44, padding: '0 12px', borderRadius: 8, fontSize: 12, fontWeight: 600, color: '#9FB3C8', border: '1px solid #2A4560', cursor: 'pointer' }}
                          >
                            Off
                          </SatinButton>
                        </div>
                      )}
                    </div>
                  );
                })}</div>
              )}

              {/* Off Duty (Collapsible) */}
              {offDutyDealers.length > 0 && (
                <div style={{ marginTop: 16 }}>
                  <SatinButton variant="secondary"
                    type="button"
                    onClick={() => setShowOffDuty(!showOffDuty)}
                    style={{ width: '100%', minHeight: 44, padding: '8px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, border: '1px solid #2A4560', color: '#9FB3C8', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                  >
                    <span>Off Duty ({offDutyDealers.length})</span>
                    {showOffDuty ? <ChevronUp style={{ width: 14, height: 14 }} /> : <ChevronDown style={{ width: 14, height: 14 }} />}
                  </SatinButton>
                  {showOffDuty && (
                    <div style={{ marginTop: 8 }}>
                      {offDutyDealers.map(d => (
                        <div key={d.id} className="dr-side-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontSize: 13, color: '#9FB3C8', fontWeight: 600 }}>{d.name || d.display_name}</span>
                          <SatinButton variant="primary"
                            type="button"
                            onClick={() => returnFromBreak(d.id)}
                            disabled={actionLoading === d.id}
                            style={{ minHeight: 44, padding: '0 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, color: '#F2F7FF', border: '1px solid rgba(16, 84, 174,0.4)', cursor: 'pointer' }}
                          >
                            Clock On
                          </SatinButton>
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

      <ConfirmDialog />

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444',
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
      <FloorQuickJumpBar tables={tables} />
    </CommanderLayout>
  );
}
