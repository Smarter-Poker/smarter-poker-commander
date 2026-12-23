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
  RefreshCw, Users, ArrowRightLeft, Coffee,
  CheckCircle2, AlertTriangle, RotateCcw, ChevronDown, ChevronUp,
  History, Power, ShieldAlert, X, Undo2,
} from 'lucide-react';
import dynamic from 'next/dynamic';
const SkeletonDark = dynamic(() => import('../../src/components/ui/SkeletonDark'), { ssr: false });
const PushStringPanel = dynamic(() => import('../../src/components/commander/dealers/PushStringPanel'), { ssr: false });
const DealerRotationModals = dynamic(() => import('../../src/components/commander/dealers/DealerRotationModals'), { ssr: false });
const FloorQuickJumpBar = dynamic(() => import('../../src/components/commander/floor/FloorQuickJumpBar'), { ssr: false });
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinPanel } from '../../src/components/commander/shared/Satin';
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
import { HARDWARE_SCAN_EVENT, isStaffBadgeScan } from '../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../src/lib/commander/scanFeedback';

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
  const [panelRefreshKey, setPanelRefreshKey] = useState(0);
  const [toast, setToast] = useState(null);

  // Direct STAFF- Dealer Badge QR Spotlight on Dealer Rotation Manager
  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isStaffBadgeScan(parsed)) return;
      const code = String(parsed.code || parsed.raw || '').trim();
      if (!code) return;
      event.preventDefault();
      const lower = code.toLowerCase();
      const suffix = lower.replace(/^(?:staff|dlr|emp)-/i, '');
      const matched = (dealers || []).find((d) => {
        const candidates = [d?.badge_code, d?.qr_code, d?.employee_id, d?.staff_id, d?.id]
          .filter(Boolean)
          .map((v) => String(v).trim().toLowerCase());
        return candidates.includes(lower) || (suffix.length >= 4 && candidates.some((c) => c.endsWith(suffix)));
      });
      if (!matched) {
        playScanTone('error');
        setToast({ type: 'error', text: `Dealer Badge ${code} Not Found On Active Shift Roster` });
        return;
      }
      playScanTone('success');
      const dName = matched.name || matched.display_name || 'Dealer';
      const activeRot = (rotations || []).find(
        (r) => !r.ended_at && String(r.dealer_id) === String(matched.id)
      );
      if (activeRot) {
        setPushTarget(matched.id);
        setToast({ type: 'success', text: `Dealer ${dName} (Table ${activeRot.table_number}) Ready To Push` });
      } else {
        setDealerQuery(dName);
        setAssignTarget(matched.id);
        setToast({ type: 'success', text: `Dealer ${dName} Selected - Pick Table To Assign` });
      }
      recordScanTelemetry({
        venueId,
        eventType: 'dealer_rotation_qr_scan',
        message: `Dealer Rotation Badge Scan: ${dName}`,
        ...(activeRot?.table_number ? { tableNumber: Number(activeRot.table_number) } : {}),
      });
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, dealers, rotations]);
  const lastGood = useLastGoodData();
  const { succeed: markLoaded, fail: keepLastGood } = lastGood;

  const poolFilter = 'combined';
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
      const [dealersResp, tablesResp, rotationsResp, gamesResp, undoResp] = await Promise.all([
        commanderFetch(`/api/commander/dealers?venue_id=${venueId}`, sigOpt),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, sigOpt),
        commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}&include_ended=1`, sigOpt),
        commanderFetch(`/api/commander/games/venue/${venueId}`, sigOpt),
        commanderFetch(`/api/commander/dealers/undo-push?venue_id=${venueId}`, sigOpt).catch(() => null),
      ]);

      const [dealersJson, tablesJson, rotationsJson, gamesJson, undoJson] = await Promise.all([
        readJson(dealersResp),
        readJson(tablesResp),
        readJson(rotationsResp),
        readJson(gamesResp),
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
  const breakDealers = dealers.filter(d => !getActiveRotation(d.id) && d.in_rotation_pool !== false && d.current_status === 'on_break');
  const offDutyDealers = dealers.filter(d => !getActiveRotation(d.id) && d.current_status === 'off_duty');
  // Any staff member can deal, but only people in the pool are counted, planned
  // or suggested. The rest are reached by scanning a badge or searching a name.
  const otherStaff = dealers.filter(d => d.in_rotation_pool === false && d.is_active !== false && !getActiveRotation(d.id));
  const availableDealers = dealers
    .filter(d => d.in_rotation_pool !== false && !getActiveRotation(d.id) && d.current_status !== 'on_break' && d.current_status !== 'off_duty')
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

  // Relief swap helper (preserved for direct relief actions)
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
    await callAction('break', entry.dealer_id, null, {
      expected_rotation: null,
      expected_status: 'available',
    });
  };

  const filteredDealingDealers = dealingDealers;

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

  const matchingDealers = [...availableDealers, ...(dealerQuery.trim() ? otherStaff : [])].filter(dealer =>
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
          summary="Push Dealers Forward One Table, Assign Open Tables, Or Send Dealers On Break."
          status={loadError ? 'Rotation Status Unavailable' : `${dealingDealers.length} Dealing · ${breakDealers.length} Break · ${availableDealers.length} Available${unassignedTables.length > 0 ? ` · ${unassignedTables.length} Open Table${unassignedTables.length > 1 ? 's' : ''}` : ''}`}
          className="px-4 py-2 border-b border-[#2A4560]"
        >
          <div className="flex items-center gap-2 ml-auto flex-wrap">
            {swappableTables.length >= 2 && (
              <SatinButton
                variant="secondary"
                onClick={() => openSwapModal()}
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <ArrowRightLeft className="w-4 h-4" /> Swap Dealers
              </SatinButton>
            )}
            {undoInfo?.eligible && (
              <SatinButton
                variant="primary"
                onClick={() => setShowUndoPreview((prev) => !prev)}
                disabled={undoLoading}
                aria-pressed={showUndoPreview}
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Undo2 className="w-4 h-4" /> Undo Last Push
              </SatinButton>
            )}
            <Link
              href="/commander/dealers"
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-[#0A1829] border border-[#2A4560] text-[#BDD0E2] hover:text-white hover:border-[#1054AE] min-h-[44px] inline-flex items-center gap-1.5"
            >
              <Users className="w-4 h-4" /> Roster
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
            <div className={`dr-grid${activeTables.length || dealingDealers.length ? '' : ' dr-idle'}`}>

            {/* ── LEFT: Currently Dealing ── */}
            <div className="dr-main">

              {/* Certification warning ONLY when an active mismatch exists */}
              {pushCertEvaluation.hasMismatches && (
                <SatinPanel
                  depth="inset"
                  role="alert"
                  aria-label="Certification Warning"
                  style={{
                    padding: '10px 14px',
                    marginBottom: 14,
                    border: '1px solid rgba(239,68,68,0.5)',
                    background: 'rgba(239,68,68,0.1)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: '#FCA5A5' }}>
                    <ShieldAlert size={14} />
                    <span>{pushCertEvaluation.mismatches[0]?.message || `${pushCertEvaluation.mismatchCount} Game Certification Mismatch`}</span>
                  </div>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => setShowCertPreview(true)}
                    className="min-h-[44px] px-3 text-xs font-bold"
                  >
                    Review
                  </SatinButton>
                </SatinPanel>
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
                              · {mins}m
                            </span>
                          </div>
                          {certMismatch && (
                            <div style={{ fontSize: 12, color: '#F2F7FF', marginTop: 4, display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
                              <ShieldAlert style={{ width: 13, height: 13 }} /> Not Certified For {formatGameLabel(tableInfo.gameType)}
                            </div>
                          )}
                        </div>
                        {mins >= 35
                          ? <span className="dr-badge overdue-badge">Overdue Down ({mins}m)</span>
                          : isOverdue && <span className="dr-badge overdue-badge">Push Due</span>}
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

              {/* On Break */}
              <div className="dr-section-title">
                <Coffee style={{ width: 14, height: 14, color: '#F2F7FF' }} /> On Break ({breakDealers.length})
              </div>
              {breakDealers.length === 0 ? (
                <div className="dr-empty" style={{ fontSize: 12, padding: 12 }}>No Dealers On Break</div>
              ) : (
                breakDealers.map(d => {
                  return (
                    <div key={d.id} className="dr-side-card break-card">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: '#fff' }}>{d.name || d.display_name}</div>
                          {d.break_started_at && (
                            <div style={{ fontSize: 12, color: '#9FB3C8' }}>
                              {minutesSince(d.break_started_at, now)}m
                              {/* A break-table break ends by itself; say when. */}
                              {d.break_ends_at && now && (
                                <span data-testid="break-table-back-in" style={{ color: '#F2F7FF', fontWeight: 700 }}>
                                  {' '}· Back In {Math.max(0, Math.ceil((new Date(d.break_ends_at).getTime() - now) / 60000))}m
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <SatinButton variant="primary"
                            type="button"
                            onClick={() => returnFromBreak(d.id)}
                            disabled={actionLoading === d.id}
                            style={{ minHeight: 44, padding: '0 14px', borderRadius: 8, fontSize: 12, fontWeight: 700, color: '#F2F7FF', border: '1px solid rgba(16, 84, 174,0.4)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}
                          >
                            <RotateCcw style={{ width: 13, height: 13 }} /> Return
                          </SatinButton>
                          <SatinButton variant="secondary"
                            type="button"
                            onClick={() => clockOffDealer(d)}
                            disabled={actionLoading === d.id}
                            style={{ minHeight: 44, padding: '0 12px', borderRadius: 8, fontSize: 12, fontWeight: 600, color: '#9FB3C8', border: '1px solid #2A4560', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}
                          >
                            Off
                          </SatinButton>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}

              {/* Available */}
              <div className="dr-section-title" style={{ marginTop: 18 }}>
                <CheckCircle2 style={{ width: 14, height: 14, color: '#F2F7FF' }} /> Available ({availableDealers.length})
              </div>
              <input type="search" aria-label="Find Available Dealers" placeholder="Search Dealer" value={dealerQuery} onChange={event => setDealerQuery(event.target.value)} className="w-full mb-3 rounded-lg border border-[#445E77] bg-[#091a2a] px-3 py-2 text-white" />
              {matchingDealers.length === 0 ? (
                <div className="dr-empty" style={{ fontSize: 12, padding: 12 }}>{dealerQuery ? 'No Matching Dealers' : 'No Dealers Available'}</div>
              ) : (
                <div className="dr-roster">{matchingDealers.map(d => {
                  const isPicking = assignTarget === d.id;
                  return (
                    <div key={d.id} className="dr-side-card">
                      <div style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {d.name || d.display_name}
                      </div>

                      {isPicking ? (
                        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #2A4560' }}>
                          <div className="dr-push-label">Select Table:</div>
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
                                  {!certified && <ShieldAlert style={{ width: 12, height: 12, color: '#EF4444' }} />}
                                </button>
                              );
                            })}
                            <button type="button" className="dr-push-cancel" onClick={() => setAssignTarget(null)}>Cancel</button>
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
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
                              {focusedTable ? `Assign T${focusedTable.table_number}` : unassignedTables.length === 1
                                ? `Assign T${unassignedTables[0].table_number}`
                                : 'Assign'}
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
