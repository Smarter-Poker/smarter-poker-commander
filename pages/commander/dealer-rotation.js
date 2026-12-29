import { floorOperationKey, finishFloorOperation } from '../../src/lib/commander/floorOperationKey';
/**
 * Dealer Rotation - One Board (2026-12-22 simplification)
 * /commander/dealer-rotation
 *
 * The page is one board, top to bottom:
 *   1. Push clock: time to the next push, the Push String key and the room's
 *      Down Length (saved for the room, synced to the wall TVs and tablets)
 *   2. Floor Alerts: Double Down, Late Push (10+ minutes over), tables without
 *      a dealer and certification warnings, each with the key that clears it
 *   3. Tables In Push Order: one row per table. Open table: Assign the next
 *      dealer in line (or Fill Open Tables for all of them at once). Seated
 *      dealer: Relieve, Break, More (move, clock off)
 *   4. Next In Line, On Break, Off Duty
 *
 * Unchanged underneath: one advance path (PushStringPanel), per-action
 * operation keys, certification checks, swap, undo and write recovery.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  RefreshCw, Users, ArrowRightLeft, Coffee,
  CheckCircle2, AlertTriangle, RotateCcw, ChevronDown, ChevronUp,
  History, Power, ShieldAlert, X, Undo2, Siren, UserPlus, Wand2, MoreHorizontal,
} from 'lucide-react';
import dynamic from 'next/dynamic';
const SkeletonDark = dynamic(() => import('../../src/components/ui/SkeletonDark'), { ssr: false });
const PushStringPanel = dynamic(() => import('../../src/components/commander/dealers/PushStringPanel'), { ssr: false });
const DealerRotationModals = dynamic(() => import('../../src/components/commander/dealers/DealerRotationModals'), { ssr: false });
const FloorQuickJumpBar = dynamic(() => import('../../src/components/commander/floor/FloorQuickJumpBar'), { ssr: false });
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinPanel } from '../../src/components/commander/shared/Satin';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useDealerRotationSignal from '../../src/lib/commander/useDealerRotationSignal';
import { useFocusParam } from '../../src/lib/commander/useFocusParam';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, apiError, readJson } from '../../src/lib/commander/apiShape';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../src/hooks/useClientNow';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { pickIncomingDealer } from '../../src/lib/commander/dealerString';
import { DEALER_PUSH_DUE_MINUTES } from '../../src/lib/commander/floorAttention';
import {
  classifyDown,
  dealerDownAlerts,
  downCountLabel,
  formatDownClock,
  normalizeDownMinutes,
  planFillOpenTables,
} from '../../src/lib/commander/dealerDownAlerts';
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

// The default down length, shared with Needs Attention. The room's saved Down
// Length (PushStringPanel, server side) replaces it as soon as it has loaded.
const PUSH_THRESHOLD = DEALER_PUSH_DUE_MINUTES;
const LINEUP_PREVIEW_COUNT = 6;

// Floor alert tone: three rising notes, once per new Late Push or Double Down.
// Not forced, so it follows the staff member's own sound setting.
function playFloorAlertTone() {
  return playToneSequence(
    [
      { freq: 659.25, delay: 0, duration: 0.14, type: 'sine', gain: 0.13 },
      { freq: 783.99, delay: 0.15, duration: 0.14, type: 'sine', gain: 0.13 },
      { freq: 987.77, delay: 0.3, duration: 0.26, type: 'sine', gain: 0.15 },
    ]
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
  // The room's down length and next dealer in line, as the push panel read
  // them from the server.
  const [downMinutes, setDownMinutes] = useState(PUSH_THRESHOLD);
  const [breakTables, setBreakTables] = useState({ ids: [], minutes: 30 });
  const alertedRef = useRef(new Set());
  const [tablePick, setTablePick] = useState(null);       // tableId choosing a dealer
  const [moreTarget, setMoreTarget] = useState(null);     // dealerId showing More actions
  const [showAllLineup, setShowAllLineup] = useState(false);
  const [filling, setFilling] = useState(false);
  const handleRoomState = useCallback((room) => {
    if (room && room.downMinutes != null) setDownMinutes(normalizeDownMinutes(room.downMinutes));
    if (room?.breakTableIds) setBreakTables({ ids: room.breakTableIds.map(String), minutes: room.breakTableMinutes });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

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
    return () => {
      controller.abort();
    };
  }, [venueId, fetchData]);

  useVisibilityPolling(() => { fetchData(); }, 30000, { enabled: Boolean(venueId) });
  useVisibilityPolling(() => setNow(Date.now()), 15000, { enabled: Boolean(venueId) });

  useCommanderSync(venueId, () => fetchData(), { entities: ['dealers', 'tables', 'games'] });
  useDealerRotationSignal(venueId, () => {
    fetchData();
    setPanelRefreshKey((k) => k + 1);
  });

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
  // Only tables in play are in it: a reserved tournament table shows on the
  // board but a string push does not touch it, so the preview must not either.
  const orderedStringTables = useMemo(() => activeTables.filter((t) => t.status === 'in_use'), [activeTables]);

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

  const callAction = async (action, dealerId, tableId = null, extraPayload = {}, opts = {}) => {
    // quiet: one step of Fill Open Tables. The caller refreshes and reports once.
    const quiet = opts && opts.quiet === true;
    if (actionLoading && !quiet) return false;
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
      if (quiet) return true;
      setPushTarget(null);
      setAssignTarget(null);
      setTablePick(null);
      setMoreTarget(null);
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

  /* ─── The Board: Rows, Alerts, Fill ────────────────────────── */

  // One row per table in push order: who is on it and where they stand in the down.
  const tableRows = useMemo(() => activeTables.map((table) => {
    const rotation = rotations.find((r) => (
      (r.table_id && String(r.table_id) === String(table.id))
      || (r.commander_tables?.id && String(r.commander_tables.id) === String(table.id))
      || ((r.commander_tables?.table_number ?? r.table_number) != null
        && String(r.commander_tables?.table_number ?? r.table_number) === String(table.table_number))
    )) || null;
    const dealer = rotation ? getDealerOnTable(table) : null;
    const info = getTableGameInfo(table);
    const mins = rotation?.started_at ? minutesSince(rotation.started_at, now) : 0;
    return {
      table,
      rotation,
      dealer,
      gameType: info.gameType,
      stakes: info.stakes,
      mins,
      down: dealer ? classifyDown(mins, downMinutes) : null,
    };
  }), [activeTables, rotations, getDealerOnTable, getTableGameInfo, now, downMinutes]);

  // Floor alerts: Double Down and Late Push (10+ minutes over), from the same
  // rule Needs Attention and the push-string API use (dealerDownAlerts).
  const downAlerts = useMemo(() => dealerDownAlerts(
    tableRows.filter((row) => row.dealer && row.rotation).map((row) => ({
      table_id: row.table.id,
      table_number: row.table.table_number,
      dealer_id: row.dealer.id,
      dealer_name: row.dealer.name || row.dealer.display_name,
      started_at: row.rotation.started_at,
    })),
    now || 0,
    downMinutes
  ), [tableRows, now, downMinutes]);

  // A dealer still down at a table that has left play. Every such dealer stays
  // on the board until released; hidden, they can never be put back in line.
  const strandedDealers = useMemo(() => {
    const shown = new Set(tableRows.map((row) => row.rotation?.id).filter(Boolean).map(String));
    return rotations.filter((r) => r && r.id && !shown.has(String(r.id))).map((r) => {
      const id = r.commander_dealers?.id || r.dealer_id;
      const known = dealers.find((d) => String(d.id) === String(id));
      return {
        rotation: r,
        dealer: known || { id, name: r.commander_dealers?.name || r.dealer_name || 'Dealer' },
        tableNumber: r.commander_tables?.table_number ?? r.table_number ?? '?',
      };
    });
  }, [tableRows, rotations, dealers]);

  const downAlertsKey = downAlerts.map((a) => `${a.kind}:${a.dealer_id}:${a.table_id}`).join('|');
  useEffect(() => {
    const live = new Set(downAlertsKey ? downAlertsKey.split('|') : []);
    let fresh = false;
    for (const key of live) {
      if (!alertedRef.current.has(key)) {
        alertedRef.current.add(key);
        fresh = true;
      }
    }
    for (const key of Array.from(alertedRef.current)) {
      if (!live.has(key)) alertedRef.current.delete(key);
    }
    if (fresh) playFloorAlertTone();
  }, [downAlertsKey]);

  // The relief dealer for a table: the next dealer in line, never the dealer
  // already on that table.
  const reliefFor = useCallback((row) => {
    if (!nextIncomingDealer) return null;
    if (row?.dealer && String(row.dealer.id) === String(nextIncomingDealer.id)) return null;
    return nextIncomingDealer;
  }, [nextIncomingDealer]);

  // Fill Open Tables: every open table gets the next rested dealer in line who
  // is certified for its game. Uncertified pairings are never made here.
  const fillPlan = useMemo(() => planFillOpenTables(
    unassignedTables.map((t) => ({ ...t, game_type: getTableGameInfo(t).gameType })),
    availableDealers,
    isDealerCertifiedForGame
  ), [unassignedTables, availableDealers, getTableGameInfo]);

  const runFillOpenTables = async (plan) => {
    if (filling || plan.length === 0) return;
    setFilling(true);
    let done = 0;
    try {
      for (const { table, dealer } of plan) {
        const ok = await callAction(null, dealer.id, table.id, {}, { quiet: true });
        if (!ok) break;
        done += 1;
      }
    } finally {
      await fetchData();
      setPanelRefreshKey((k) => k + 1);
      broadcastChange('dealers');
      broadcastChange('tables');
      setFilling(false);
    }
    if (done === plan.length) {
      writeRecovery.clear();
      setToast({ type: 'success', text: `${done} ${done === 1 ? 'Table' : 'Tables'} Filled` });
    } else {
      setToast((prev) => ({
        type: 'error',
        text: `${done} Of ${plan.length} Tables Filled${prev?.type === 'error' && prev.text ? ` · ${prev.text}` : ''}`,
      }));
    }
  };

  const fillOpenTables = () => {
    const plan = fillPlan.assignments;
    if (filling || plan.length === 0) return;
    const lines = plan.map(({ table, dealer }) => `Table ${table.table_number} ${dealer.name || dealer.display_name}`);
    const left = fillPlan.unfilled.length
      ? ` Table ${fillPlan.unfilled.map((t) => t.table_number).join(', ')} Stays Open: No Certified Dealer In Line.`
      : '';
    requestConfirm(
      `Fill ${plan.length} Open ${plan.length === 1 ? 'Table' : 'Tables'}? (${lines.join(', ')})${left}`,
      () => runFillOpenTables(plan),
      { confirmLabel: plan.length === 1 ? 'Fill Table' : 'Fill Tables', cancelLabel: 'Cancel', variant: 'info' }
    );
  };

  const relieveTable = (row) => {
    const relief = reliefFor(row);
    if (!relief || !row?.table) return;
    pushDealer(relief, row.table);
  };

  const lineupDealers = showAllLineup || dealerQuery.trim() ? matchingDealers : matchingDealers.slice(0, LINEUP_PREVIEW_COUNT);
  const alertCount = downAlerts.length + (pushCertEvaluation.hasMismatches ? 1 : 0) + (unassignedTables.length > 0 ? 1 : 0) + strandedDealers.length;

  if (!staff || loading) {
    return (
      <CommanderLayout title="Dealer Rotation" backHref="/commander/dashboard?card=floor">
        <SEOHead title="Commander - Dealer Rotation" description="Club Commander Dealer Rotation Manager" noindex={true} />
        <main style={{ minHeight: '100vh', background: '#040D18', padding: 16 }}>
          <div style={{ maxWidth: 1100, margin: '0 auto' }}>
            <div style={{ background: '#0A1829', height: 22, width: 180, borderRadius: 6, marginBottom: 16 }} />
            <SkeletonDark variant="dealer-rotation" />
          </div>
        </main>
      </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Dealer Rotation" backHref="/commander/dashboard?card=floor">
      <SEOHead title="Commander - Dealer Rotation" description="Club Commander Dealer Rotation Manager" noindex={true} />

      <InlineStyle css={`
        .dr-page { min-height: 100vh; background: var(--sd-surface-base, #040D18); color: var(--sd-text, #F2F7FF); font-family: 'Inter', sans-serif;
          --dr-row-bg: linear-gradient(180deg, #10243c 0%, #0a1829 100%);
          --dr-row-open-bg: linear-gradient(180deg, #0b1a2c 0%, #07111e 100%);
          --dr-row-edge: rgba(16, 84, 174, 0.46);
          --dr-row-shadow: inset 0 1px 0 rgba(190, 225, 255, 0.16), inset 0 -2px 5px rgba(0, 0, 0, 0.35), 0 4px 8px rgba(0, 0, 0, 0.42);
          --dr-well-bg: #06101c;
          --dr-well-shadow: inset 0 2px 5px rgba(0, 0, 0, 0.6), 0 1px 0 rgba(170, 215, 255, 0.08);
          --dr-track-bg: #030a13;
          --dr-alerts-bg: linear-gradient(180deg, #2a0d12 0%, #1a0a10 100%);
          --dr-alerts-shadow: inset 0 1px 0 rgba(255, 170, 170, 0.22), inset 0 -2px 6px rgba(0, 0, 0, 0.5), 0 10px 22px rgba(0, 0, 0, 0.5), 0 0 22px rgba(239, 68, 68, 0.16);
          --dr-alert-bg: linear-gradient(180deg, rgba(12, 22, 38, 0.92) 0%, rgba(8, 15, 27, 0.96) 100%);
          --dr-alert-head: #ffb4b4;
          --dr-late-ink: #ff8f8f;
          --dr-late-note: #ffb4b4; }
        @media screen {
          html[data-sd-theme="light"] .dr-page {
            --dr-row-bg: linear-gradient(180deg, #ffffff 0%, #eef4fa 100%);
            --dr-row-open-bg: linear-gradient(180deg, #f4f8fc 0%, #e6eef7 100%);
            --dr-row-edge: #b4c7da;
            --dr-row-shadow: inset 0 1px 0 #ffffff, inset 0 -2px 3px rgba(142, 166, 190, 0.3), 0 3px 6px rgba(11, 28, 46, 0.1);
            --dr-well-bg: #e4ecf5;
            --dr-well-shadow: inset 0 2px 4px rgba(11, 28, 46, 0.16), 0 1px 0 #ffffff;
            --dr-track-bg: #c9d8e8;
            --dr-alerts-bg: linear-gradient(180deg, #fff3f3 0%, #ffe4e4 100%);
            --dr-alerts-shadow: inset 0 1px 0 #ffffff, 0 6px 14px rgba(185, 28, 28, 0.14);
            --dr-alert-bg: linear-gradient(180deg, #ffffff 0%, #f6f9fd 100%);
            --dr-alert-head: #b91c1c;
            --dr-late-ink: #b91c1c;
            --dr-late-note: #b91c1c; }
        }
        .dr-wrap { padding: 16px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; max-width: 1600px; margin: 0 auto; }
        .dr-cols { display: grid; grid-template-columns: minmax(0, 3fr) minmax(min(100%, 300px), 2fr); gap: 16px; align-items: start; }
        @media (max-width: 900px) { .dr-cols { grid-template-columns: minmax(0, 1fr); } }

        .dr-panel { padding: 14px; }
        .dr-panel + .dr-panel { margin-top: 16px; }
        .dr-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
        .dr-section-title { font-size: 13px; font-weight: 800; color: var(--sd-silver, #BDD0E2); text-transform: uppercase; letter-spacing: 0.14em; display: flex; align-items: center; gap: 8px; }
        .dr-count { display: inline-flex; align-items: center; justify-content: center; min-width: 26px; height: 22px; padding: 0 7px; border-radius: 999px; font-size: 12px; font-weight: 800; letter-spacing: 0; color: #F2F7FF;
          background: linear-gradient(180deg, #1b3a5c 0%, #0f2742 100%); box-shadow: inset 0 1px 0 rgba(190, 225, 255, 0.28), 0 2px 3px rgba(0, 0, 0, 0.5); }

        /* Floor Alerts */
        .dr-alerts { padding: 14px; border-radius: 16px; position: relative; overflow: hidden;
          background: var(--dr-alerts-bg);
          border: 1px solid rgba(239, 68, 68, 0.55);
          box-shadow: var(--dr-alerts-shadow); }
        .dr-alerts .dr-section-title { color: var(--dr-alert-head); }
        .dr-alerts .dr-count { background: linear-gradient(180deg, #e04747 0%, #a01f24 100%); color: #fff; box-shadow: inset 0 1px 0 rgba(255, 220, 220, 0.45), 0 2px 4px rgba(0, 0, 0, 0.55); }
        .dr-alert { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 12px; border-radius: 12px;
          background: var(--dr-alert-bg); border: 1px solid var(--dr-row-edge); box-shadow: var(--dr-row-shadow); }
        .dr-alert + .dr-alert { margin-top: 8px; }
        .dr-alert__icon { width: 36px; height: 36px; border-radius: 10px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; color: #fff;
          background: linear-gradient(180deg, #ef5350 0%, #b3262b 100%); box-shadow: inset 0 1px 0 rgba(255, 225, 225, 0.5), 0 3px 5px rgba(0, 0, 0, 0.55); }
        .dr-alert__icon.info { background: linear-gradient(180deg, #2f73d9 0%, #0c55c0 100%); box-shadow: inset 0 1px 0 rgba(215, 235, 255, 0.5), 0 3px 5px rgba(0, 0, 0, 0.55); }
        .dr-alert__text { flex: 1 1 180px; min-width: 0; }
        .dr-alert__title { font-size: 15px; font-weight: 800; color: var(--sd-text, #fff); }
        .dr-alert__detail { font-size: 13px; color: var(--sd-silver, #BDD0E2); margin-top: 1px; }

        /* Table Rows */
        .dr-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 14px; position: relative;
          background: var(--dr-row-bg); border: 1px solid var(--dr-row-edge); box-shadow: var(--dr-row-shadow); }
        .dr-row + .dr-row { margin-top: 8px; }
        .dr-row[data-state="open"] { background: var(--dr-row-open-bg); border-style: dashed; }
        .dr-row[data-state="soon"], .dr-row[data-state="due"] { border-color: #1054AE; }
        .dr-row[data-state="late"], .dr-row[data-state="double"] { border-color: rgba(239, 68, 68, 0.75);
          box-shadow: var(--dr-row-shadow), 0 0 16px rgba(239, 68, 68, 0.2); }
        .dr-row[data-focused="true"] { outline: 3px solid var(--sd-focus-ring, #1054AE); outline-offset: 2px; }
        .dr-plate { width: 54px; height: 54px; border-radius: 14px; display: flex; flex-direction: column; align-items: center; justify-content: center; flex-shrink: 0;
          background: linear-gradient(145deg, #3a4b60 0%, #1b2838 42%, #0f1a28 100%);
          border: 1px solid rgba(200, 225, 250, 0.3);
          box-shadow: inset 0 2px 1px rgba(235, 245, 255, 0.42), inset 0 -3px 5px rgba(0, 0, 0, 0.6), 0 4px 7px rgba(0, 0, 0, 0.55); }
        .dr-plate small { font-size: 9px; font-weight: 800; letter-spacing: 0.16em; color: #9FB3C8; line-height: 1; }
        .dr-plate b { font-size: 21px; font-weight: 900; line-height: 1.05;
          background: linear-gradient(180deg, #ffffff 0%, #dcecff 48%, #8fb4dc 100%); -webkit-background-clip: text; background-clip: text; color: transparent; }
        .dr-row[data-state="late"] .dr-plate, .dr-row[data-state="double"] .dr-plate { border-color: rgba(255, 150, 150, 0.6); }
        .dr-row__main { min-width: 0; }
        .dr-name { font-size: 16px; font-weight: 800; color: var(--sd-text, #fff); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .dr-name.open { color: var(--sd-text, #F2F7FF); }
        .dr-meta { font-size: 13px; color: var(--sd-muted, #9FB3C8); margin-top: 1px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
        .dr-bar { margin-top: 8px; height: 7px; border-radius: 999px; overflow: hidden; background: var(--dr-track-bg); box-shadow: inset 0 2px 3px rgba(0, 0, 0, 0.35); }
        .dr-bar > span { display: block; height: 100%; border-radius: 999px;
          background: linear-gradient(180deg, #2f73d9 0%, #1054AE 58%, #0c3f8a 100%); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45), 0 0 8px rgba(16, 84, 174, 0.5); }
        .dr-row[data-state="late"] .dr-bar > span, .dr-row[data-state="double"] .dr-bar > span { background: linear-gradient(180deg, #ff9a9a 0%, #e23b3b 60%, #a81f1f 100%); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.4), 0 0 8px rgba(239, 68, 68, 0.55); }
        .dr-clock { text-align: right; flex-shrink: 0; max-width: 104px; }
        .dr-clock b { display: block; font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; font-size: 20px; font-weight: 800; color: var(--sd-text, #F2F7FF); line-height: 1.1; }
        .dr-clock span { display: block; font-size: 12px; font-weight: 700; color: var(--sd-muted, #9FB3C8); }
        .dr-row[data-state="due"] .dr-clock span { color: var(--sd-text, #F2F7FF); font-weight: 800; }
        .dr-row[data-state="late"] .dr-clock b, .dr-row[data-state="double"] .dr-clock b { color: var(--dr-late-ink); }
        .dr-row[data-state="late"] .dr-clock span, .dr-row[data-state="double"] .dr-clock span { color: var(--dr-late-note); }
        .dr-flag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; color: #fff;
          background: linear-gradient(180deg, #ef5350 0%, #b3262b 100%); box-shadow: inset 0 1px 0 rgba(255, 225, 225, 0.5), 0 2px 3px rgba(0, 0, 0, 0.5); }
        .dr-flag.cert { background: linear-gradient(180deg, #44586f 0%, #263749 100%); box-shadow: inset 0 1px 0 rgba(220, 235, 250, 0.35), 0 2px 3px rgba(0, 0, 0, 0.5); }
        .dr-keys { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
        .dr-keys.two { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); }
        .dr-keys > * { min-height: 44px; justify-content: center; font-size: 13px; font-weight: 800; gap: 5px; min-width: 0; padding-left: 6px; padding-right: 6px; }
        .dr-keys > * > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        @media (min-width: 1100px) {
          .dr-row { grid-template-columns: auto minmax(0, 1fr) auto auto; }
          .dr-keys { grid-column: auto; grid-template-columns: repeat(3, auto); }
          .dr-keys.two { grid-template-columns: repeat(2, auto); }
          .dr-keys > * { padding-left: 14px; padding-right: 14px; }
        }
        .dr-picker { grid-column: 1 / -1; padding: 10px 12px; border-radius: 12px; background: var(--dr-well-bg); box-shadow: var(--dr-well-shadow); }
        .dr-push-label { font-size: 12px; color: var(--sd-silver, #BDD0E2); margin-bottom: 8px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; }
        .dr-push-tables { display: flex; flex-wrap: wrap; gap: 6px; }
        .dr-push-tables > * { min-height: 44px; font-size: 13px; font-weight: 700; gap: 5px; }

        /* Lineup */
        .dr-line { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 12px;
          background: var(--dr-row-bg); border: 1px solid var(--dr-row-edge); box-shadow: var(--dr-row-shadow); flex-wrap: wrap; }
        .dr-line + .dr-line { margin-top: 6px; }
        .dr-line[data-next="true"] { border-color: #1054AE; box-shadow: var(--dr-row-shadow), 0 0 14px rgba(16, 84, 174, 0.3); }
        .dr-pos { width: 30px; height: 30px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex-shrink: 0; font-size: 13px; font-weight: 900; color: #fff;
          background: linear-gradient(180deg, #2f73d9 0%, #0c55c0 100%); box-shadow: inset 0 1px 0 rgba(215, 235, 255, 0.55), 0 2px 4px rgba(0, 0, 0, 0.55); }
        .dr-pos.rest { background: linear-gradient(180deg, #44586f 0%, #263749 100%); box-shadow: inset 0 1px 0 rgba(220, 235, 250, 0.35), 0 2px 4px rgba(0, 0, 0, 0.55); }
        .dr-line__who { flex: 1 1 90px; min-width: 0; }
        .dr-line__name { font-size: 15px; font-weight: 700; color: var(--sd-text, #F2F7FF); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .dr-line__sub { font-size: 12px; color: var(--sd-muted, #9FB3C8); }
        .dr-line__keys { display: flex; gap: 6px; }
        .dr-line__keys > * { min-height: 44px; font-size: 13px; font-weight: 800; gap: 5px; padding-left: 10px; padding-right: 10px; }
        .dr-search { width: 100%; min-height: 44px; margin-bottom: 10px; border-radius: 10px; border: 1px solid var(--sd-border, #2A4560); background: var(--dr-well-bg); padding: 8px 12px; color: var(--sd-text, #fff); box-shadow: var(--dr-well-shadow); }
        .dr-wide { width: 100%; min-height: 44px; justify-content: center; margin-top: 10px; font-size: 13px; font-weight: 700; gap: 6px; }

        .dr-timeline { margin-top: 10px; border-radius: 10px; padding: 10px 14px; background: var(--dr-well-bg); box-shadow: var(--dr-well-shadow); }
        .dr-timeline-item { display: flex; align-items: flex-start; gap: 10px; padding: 6px 0; font-size: 13px; color: var(--sd-muted, #9FB3C8); border-bottom: 1px solid var(--sd-border, #132A42); }
        .dr-timeline-item:last-child { border-bottom: none; }
        .dr-timeline-dot { width: 7px; height: 7px; border-radius: 50%; background: #1054AE; margin-top: 6px; flex-shrink: 0; }
        .dr-timeline-text b { color: var(--sd-text, #F2F7FF); }

        .dr-empty { text-align: center; padding: 18px; color: var(--sd-muted, #9FB3C8); font-size: 14px; }
        .dr-empty strong { display: block; color: var(--sd-text, #F2F7FF); font-size: 15px; margin-bottom: 2px; }
      `} />

      <main className="dr-page">
        <PageBar
          title="Dealer Rotation"
          summary="One Board For The Room. Push String Moves Every Dealer Forward One Table. Fill Open Tables Seats The Next Dealers In Line. Floor Alerts Show Double Downs And Pushes More Than 10 Minutes Late."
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
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => router.push('/commander/dealer-portal')}
              data-testid="rotation-open-portal-btn"
              className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Users className="w-4 h-4" /> Dealer Portal
            </SatinButton>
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
          <div className="dr-wrap">
            {/* ── 1. Push Clock ── */}
            <div>
              {focusedTable && (
                <p className="text-sm mb-2" role="status">
                  <span className="font-bold text-[#F2F7FF]">Table {focusedTable.table_number}</span> · {getDealerOnTable(focusedTable)?.name || "Needs A Dealer"} · Highlighted In The Tables Below
                </p>
              )}
              <PushStringPanel
                variant="board"
                venueId={venueId}
                requestConfirm={requestConfirm}
                refreshKey={panelRefreshKey}
                focusTableId={focusedTable ? focusedTable.id : null}
                advanceRef={pushAdvanceRef}
                onAdvanceStateChange={handlePushAdvanceState}
                onRoomState={handleRoomState}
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

            {/* ── 2. Floor Alerts: Double Downs, Late Pushes, Open Tables, Certification ── */}
            {alertCount > 0 && (
              <section className="dr-alerts" role="alert" aria-label="Floor Alerts">
                <div className="dr-head">
                  <div className="dr-section-title">
                    <Siren style={{ width: 16, height: 16 }} /> Floor Alerts <span className="dr-count">{alertCount}</span>
                  </div>
                </div>
                {downAlerts.map((alert) => {
                  const row = tableRows.find((r) => String(r.table.id) === String(alert.table_id));
                  const relief = reliefFor(row);
                  return (
                    <div key={`${alert.kind}:${alert.dealer_id}`} className="dr-alert" data-alert={alert.kind}>
                      <div className="dr-alert__icon"><Siren style={{ width: 18, height: 18 }} /></div>
                      <div className="dr-alert__text">
                        <div className="dr-alert__title">{alert.title}</div>
                        <div className="dr-alert__detail">{alert.detail}</div>
                      </div>
                      {relief ? (
                        <SatinButton
                          variant="danger"
                          onClick={() => relieveTable(row)}
                          disabled={Boolean(actionLoading) || filling}
                          className="min-h-[44px] px-4 text-sm font-extrabold inline-flex items-center gap-1.5"
                        >
                          <ArrowRightLeft className="w-4 h-4" /> Relieve With {relief.name || relief.display_name}
                        </SatinButton>
                      ) : (
                        <SatinButton
                          variant="danger"
                          onClick={handlePushString}
                          disabled={!pushAdvance.canAdvance}
                          className="min-h-[44px] px-4 text-sm font-extrabold inline-flex items-center gap-1.5"
                        >
                          <ArrowRightLeft className="w-4 h-4" /> Push Now
                        </SatinButton>
                      )}
                    </div>
                  );
                })}
                {unassignedTables.length > 0 && (
                  <div className="dr-alert" data-alert="open_tables">
                    <div className="dr-alert__icon info"><AlertTriangle style={{ width: 18, height: 18 }} /></div>
                    <div className="dr-alert__text">
                      <div className="dr-alert__title">
                        {unassignedTables.length} Active Table{unassignedTables.length > 1 ? 's' : ''} Without A Dealer
                      </div>
                      <div className="dr-alert__detail">
                        Table {unassignedTables.map(t => t.table_number).join(', ')}
                        {fillPlan.assignments.length === 0 ? ' · No Dealer In Line' : ''}
                      </div>
                    </div>
                    {fillPlan.assignments.length > 0 ? (
                      <SatinButton
                        variant="primary"
                        onClick={fillOpenTables}
                        disabled={filling || Boolean(actionLoading)}
                        className="min-h-[44px] px-4 text-sm font-extrabold inline-flex items-center gap-1.5"
                      >
                        <Wand2 className="w-4 h-4" /> {filling ? 'Filling...' : `Fill ${fillPlan.assignments.length} Open ${fillPlan.assignments.length === 1 ? 'Table' : 'Tables'}`}
                      </SatinButton>
                    ) : (
                      <Link
                        href="/commander/dealers"
                        className="cmd-satin-btn min-h-[44px] px-4 text-sm font-extrabold inline-flex items-center gap-1.5"
                        data-variant="secondary"
                      >
                        <Users className="w-4 h-4" /> Open Roster
                      </Link>
                    )}
                  </div>
                )}
                {strandedDealers.map(({ rotation, dealer, tableNumber }) => (
                  <div key={`stranded:${rotation.id}`} className="dr-alert" data-alert="stranded">
                    <div className="dr-alert__icon"><Power style={{ width: 18, height: 18 }} /></div>
                    <div className="dr-alert__text">
                      <div className="dr-alert__title">{`${dealer.name || dealer.display_name} Still On Closed Table ${tableNumber}`}</div>
                      <div className="dr-alert__detail">{`Down ${formatDownClock(minutesSince(rotation.started_at, now))}. Release To Put Them Back In Line.`}</div>
                    </div>
                    <SatinButton
                      variant="primary"
                      onClick={() => callAction('push', dealer.id)}
                      disabled={Boolean(actionLoading) || filling}
                      className="min-h-[44px] px-4 text-sm font-extrabold inline-flex items-center gap-1.5"
                    >
                      <RotateCcw className="w-4 h-4" /> Release Dealer
                    </SatinButton>
                  </div>
                ))}
                {/* Certification warning ONLY when an active mismatch exists */}
                {pushCertEvaluation.hasMismatches && (
                  <div className="dr-alert" data-alert="certification" aria-label="Certification Warning">
                    <div className="dr-alert__icon"><ShieldAlert style={{ width: 18, height: 18 }} /></div>
                    <div className="dr-alert__text">
                      <div className="dr-alert__title">
                        {pushCertEvaluation.mismatches[0]?.message || `${pushCertEvaluation.mismatchCount} Game Certification Mismatch`}
                      </div>
                      {pushCertEvaluation.mismatchCount > 1 && (
                        <div className="dr-alert__detail">{pushCertEvaluation.mismatchCount} Certification Warnings On The Next Push</div>
                      )}
                    </div>
                    <SatinButton
                      variant="secondary"
                      onClick={() => setShowCertPreview(true)}
                      className="min-h-[44px] px-4 text-sm font-extrabold"
                    >
                      Review
                    </SatinButton>
                  </div>
                )}
              </section>
            )}

            <div className="dr-cols">
              {/* ── 3. Tables In Push Order ── */}
              <div>
                <SatinPanel as="section" depth="raised" className="dr-panel" aria-label="Tables In Push Order">
                  <div className="dr-head">
                    <div className="dr-section-title">
                      <ArrowRightLeft style={{ width: 15, height: 15 }} /> Tables In Push Order <span className="dr-count">{tableRows.length}</span>
                    </div>
                  </div>

                  {tableRows.length === 0 ? (
                    <div className="dr-empty">
                      <strong>No Tables In The Rotation</strong>
                      <p>Open A Game To Add A Table To The Rotation.</p>
                      <Link className="cmd-satin-btn inline-flex mt-3 min-h-[44px] px-4 items-center font-extrabold" data-variant="primary" href="/commander/open-game">Open Cash Game</Link>
                    </div>
                  ) : (
                    tableRows.map((row) => {
                      const { table, dealer, rotation, down, mins } = row;
                      const isFocused = Boolean(focusedTable && String(focusedTable.id) === String(table.id));
                      const gameLine = [row.gameType ? formatGameLabel(row.gameType) : '', row.stakes || ''].filter(Boolean).join(' ');

                      /* Open Table: Assign The Next Dealer In Line, Or Choose One */
                      if (!dealer) {
                        const pick = fillPlan.assignments.find((a) => String(a.table.id) === String(table.id))?.dealer || null;
                        const choosing = tablePick === table.id;
                        return (
                          <div key={table.id} className="dr-row" data-state="open" data-focused={isFocused ? 'true' : undefined}>
                            <div className="dr-plate" data-dark-surface=""><small>TABLE</small><b>{table.table_number}</b></div>
                            <div className="dr-row__main">
                              <div className="dr-name open">Needs A Dealer</div>
                              <div className="dr-meta">{gameLine && <span>{gameLine}</span>}</div>
                            </div>
                            <div className="dr-clock"><span>Open</span></div>
                            {choosing ? (
                              <div className="dr-picker">
                                <div className="dr-push-label">Choose A Dealer For Table {table.table_number}</div>
                                <div className="dr-push-tables">
                                  {availableDealers.length === 0 && <span className="dr-meta">No Dealer In Line</span>}
                                  {availableDealers.map((d) => {
                                    const certified = isDealerCertifiedForGame(d, row.gameType);
                                    return (
                                      <SatinChip
                                        key={d.id}
                                        tone={certified ? 'default' : 'danger'}
                                        disabled={Boolean(actionLoading) || filling}
                                        onClick={() => assignDealer(d, table)}
                                        className="px-3 inline-flex items-center"
                                      >
                                        <span>{d.name || d.display_name}</span>
                                        {!certified && <ShieldAlert style={{ width: 13, height: 13 }} />}
                                      </SatinChip>
                                    );
                                  })}
                                  <SatinButton variant="ghost" onClick={() => setTablePick(null)} className="px-3">Cancel</SatinButton>
                                </div>
                              </div>
                            ) : (
                              <div className="dr-keys two">
                                <SatinButton
                                  variant="primary"
                                  data-focus="assign-dealer"
                                  onClick={() => (pick ? assignDealer(pick, table) : setTablePick(table.id))}
                                  disabled={Boolean(actionLoading) || filling}
                                  className="inline-flex items-center"
                                >
                                  <UserPlus className="w-4 h-4 shrink-0" />
                                  <span>{pick ? `Assign ${pick.name || pick.display_name}` : 'Assign Dealer'}</span>
                                </SatinButton>
                                <SatinButton
                                  variant="secondary"
                                  onClick={() => setTablePick(table.id)}
                                  disabled={Boolean(actionLoading) || filling}
                                  className="inline-flex items-center"
                                >
                                  <span>Choose</span>
                                </SatinButton>
                              </div>
                            )}
                          </div>
                        );
                      }

                      /* Seated Dealer */
                      const isLoading = actionLoading === dealer.id;
                      const state = down?.state || 'ok';
                      const downsCount = dealerWorkload[String(dealer.id)]?.downsToday ?? shiftStatsByDealer[String(dealer.id)]?.downs ?? 1;
                      const certMismatch = !isDealerCertifiedForGame(dealer, row.gameType);
                      const relief = reliefFor(row);
                      const tableInfo = getTableInfo(rotation);
                      const clockNote = state === 'double'
                        ? 'Overdue Down'
                        : state === 'late'
                          ? `${down.over}m Late`
                          : state === 'due'
                            ? 'Push Due'
                            : state === 'soon' ? 'Push Soon' : `${down.left}m Left`;
                      return (
                        <div key={table.id} className="dr-row" data-state={state} data-focused={isFocused ? 'true' : undefined}>
                          <div className="dr-plate" data-dark-surface=""><small>TABLE</small><b>{table.table_number}</b></div>
                          <div className="dr-row__main">
                            <div className="dr-name">{dealer.name || dealer.display_name}</div>
                            <div className="dr-meta">
                              {gameLine && <span>{gameLine}</span>}
                              <span>Down {downsCount} Today</span>
                              {table.status !== 'in_use' && <span>Not In Push String</span>}
                              {breakTables.ids.includes(String(table.id)) && (
                                <span className="dr-flag cert"><Coffee style={{ width: 11, height: 11 }} /> Dealer Break · {breakTables.minutes}m</span>
                              )}
                              {state === 'double' && <span className="dr-flag">{downCountLabel(down.downs)}</span>}
                              {state === 'late' && <span className="dr-flag">Late Push</span>}
                              {certMismatch && (
                                <span className="dr-flag cert"><ShieldAlert style={{ width: 11, height: 11 }} /> Not Certified For {formatGameLabel(row.gameType)}</span>
                              )}
                            </div>
                            <div className="dr-bar" aria-hidden="true"><span style={{ width: `${Math.round((down?.progress ?? 0) * 100)}%` }} /></div>
                          </div>
                          <div className="dr-clock">
                            <b>{formatDownClock(mins)}</b>
                            <span>{clockNote}</span>
                          </div>

                          {pushTarget === dealer.id ? (
                            <div className="dr-picker">
                              <div className="dr-push-label">Move {dealer.name} To Table</div>
                              <div className="dr-push-tables">
                                {activeTables.map(t => {
                                  const isCurrent = (tableInfo.id && String(t.id) === String(tableInfo.id))
                                    || String(t.table_number) === String(tableInfo.number);
                                  const gInfo = getTableGameInfo(t);
                                  const certified = isDealerCertifiedForGame(dealer, gInfo.gameType);
                                  return (
                                    <SatinChip
                                      key={t.id}
                                      tone={certified ? 'default' : 'danger'}
                                      disabled={isCurrent || isLoading}
                                      onClick={() => !isCurrent && pushDealer(dealer, t)}
                                      className="px-3 inline-flex items-center"
                                    >
                                      <span>T{t.table_number}</span>
                                      {gInfo.gameType && <span style={{ fontWeight: 500 }}>{formatGameLabel(gInfo.gameType)}</span>}
                                      {!isTableAssigned(t) && <span style={{ fontWeight: 500 }}>Open</span>}
                                      {!certified && <ShieldAlert style={{ width: 13, height: 13 }} />}
                                    </SatinChip>
                                  );
                                })}
                                <SatinButton variant="ghost" onClick={() => setPushTarget(null)} className="px-3">Cancel</SatinButton>
                              </div>
                            </div>
                          ) : moreTarget === dealer.id ? (
                            <div className="dr-keys">
                              <SatinButton variant="secondary" onClick={() => { setMoreTarget(null); setPushTarget(dealer.id); }} disabled={isLoading} className="inline-flex items-center">
                                <ArrowRightLeft className="w-4 h-4 shrink-0" /> <span>Move</span>
                              </SatinButton>
                              <SatinButton variant="danger" onClick={() => clockOffDealer(dealer)} disabled={isLoading} className="inline-flex items-center">
                                <Power className="w-4 h-4 shrink-0" /> <span>Clock Off</span>
                              </SatinButton>
                              <SatinButton variant="ghost" onClick={() => setMoreTarget(null)} className="inline-flex items-center">
                                <span>Back</span>
                              </SatinButton>
                            </div>
                          ) : (
                            <div className="dr-keys">
                              <SatinButton
                                variant={state === 'ok' || state === 'soon' ? 'secondary' : 'primary'}
                                onClick={() => relieveTable(row)}
                                disabled={isLoading || !relief || filling}
                                title={relief ? `${relief.name || relief.display_name} Takes Table ${table.table_number}` : 'No Dealer In Line'}
                                className="inline-flex items-center"
                              >
                                <ArrowRightLeft className="w-4 h-4 shrink-0" /> <span>Relieve</span>
                              </SatinButton>
                              <SatinButton variant="secondary" onClick={() => sendOnBreak(dealer.id)} disabled={isLoading} className="inline-flex items-center">
                                <Coffee className="w-4 h-4 shrink-0" /> <span>Break</span>
                              </SatinButton>
                              <SatinButton variant="secondary" onClick={() => setMoreTarget(dealer.id)} disabled={isLoading} aria-label={`More Actions For ${dealer.name || 'Dealer'}`} className="inline-flex items-center">
                                <MoreHorizontal className="w-4 h-4 shrink-0" /> <span>More</span>
                              </SatinButton>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}

                  {/* ── Rotation History Toggle ── */}
                  <SatinButton variant="ghost" className="dr-wide" onClick={() => setShowHistory(!showHistory)} aria-expanded={showHistory}>
                    <History style={{ width: 14, height: 14 }} />
                    Rotation History ({history.length})
                    {showHistory ? <ChevronUp style={{ width: 14, height: 14 }} /> : <ChevronDown style={{ width: 14, height: 14 }} />}
                  </SatinButton>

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
                              {' '}({formatDownClock(mins)})
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {showHistory && history.length === 0 && (
                    <div className="dr-empty" style={{ marginTop: 8 }}>No Rotation History Yet Today</div>
                  )}
                </SatinPanel>
              </div>

              {/* ── 4. Next In Line, On Break, Off Duty ── */}
              <div>
                <SatinPanel as="section" depth="raised" className="dr-panel" aria-label="Next In Line">
                  <div className="dr-head">
                    <div className="dr-section-title">
                      <CheckCircle2 style={{ width: 15, height: 15 }} /> Next In Line <span className="dr-count">{availableDealers.length}</span>
                    </div>
                  </div>
                  {(availableDealers.length > LINEUP_PREVIEW_COUNT || dealerQuery) && (
                    <input type="search" aria-label="Find Available Dealers" placeholder="Search Dealer" value={dealerQuery} onChange={event => setDealerQuery(event.target.value)} className="dr-search" />
                  )}
                  {matchingDealers.length === 0 ? (
                    <div className="dr-empty">{dealerQuery ? 'No Matching Dealers' : 'No Dealers Available'}</div>
                  ) : (
                    lineupDealers.map((d, idx) => {
                      const isPicking = assignTarget === d.id;
                      const inPool = d.in_rotation_pool !== false;
                      const isNext = Boolean(nextIncomingDealer && String(nextIncomingDealer.id) === String(d.id));
                      const rested = shiftStatsByDealer[String(d.id)]?.lastEndedAt
                        ? minutesSince(new Date(shiftStatsByDealer[String(d.id)].lastEndedAt).toISOString(), now)
                        : null;
                      return (
                        <div key={d.id} className="dr-line" data-next={isNext ? 'true' : undefined}>
                          <div className={`dr-pos${inPool && !dealerQuery.trim() ? '' : ' rest'}`}>{inPool && !dealerQuery.trim() ? idx + 1 : '·'}</div>
                          <div className="dr-line__who">
                            <div className="dr-line__name">{d.name || d.display_name}</div>
                            <div className="dr-line__sub">
                              {isNext ? 'Next In' : inPool ? 'Ready' : 'Staff - Not In Pool'}
                              {rested !== null ? ` · Rested ${formatDownClock(rested)}` : ''}
                            </div>
                          </div>
                          {isPicking ? (
                            <div className="dr-picker" style={{ flex: '1 1 100%' }}>
                              <div className="dr-push-label">Select Table</div>
                              <div className="dr-push-tables">
                                {activeTables.map(t => {
                                  const gInfo = getTableGameInfo(t);
                                  const certified = isDealerCertifiedForGame(d, gInfo.gameType);
                                  return (
                                    <SatinChip
                                      key={t.id}
                                      tone={certified ? 'default' : 'danger'}
                                      disabled={actionLoading === d.id}
                                      onClick={() => assignDealer(d, t)}
                                      className="px-3 inline-flex items-center"
                                    >
                                      <span>T{t.table_number}</span>
                                      {!isTableAssigned(t) && <span style={{ fontWeight: 500 }}>Open</span>}
                                      {!certified && <ShieldAlert style={{ width: 13, height: 13 }} />}
                                    </SatinChip>
                                  );
                                })}
                                <SatinButton variant="ghost" onClick={() => setAssignTarget(null)} className="px-3">Cancel</SatinButton>
                              </div>
                            </div>
                          ) : (
                            <div className="dr-line__keys">
                              {activeTables.length > 0 && (
                                <SatinButton variant={isNext ? 'primary' : 'secondary'}
                                  type="button"
                                  onClick={() => {
                                    if (focusedTable || unassignedTables.length === 1) {
                                      assignDealer(d, focusedTable || unassignedTables[0]);
                                    } else {
                                      setAssignTarget(d.id);
                                    }
                                  }}
                                  disabled={actionLoading === d.id || filling}
                                  className="px-3 inline-flex items-center"
                                >
                                  {focusedTable ? `Assign T${focusedTable.table_number}` : unassignedTables.length === 1
                                    ? `Assign T${unassignedTables[0].table_number}`
                                    : 'Assign'}
                                </SatinButton>
                              )}
                              <SatinButton variant="secondary"
                                type="button"
                                onClick={() => sendOnBreak(d.id)}
                                disabled={actionLoading === d.id || filling}
                                className="px-3 inline-flex items-center"
                              >
                                Break
                              </SatinButton>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                  {!dealerQuery.trim() && matchingDealers.length > LINEUP_PREVIEW_COUNT && (
                    <SatinButton variant="ghost" className="dr-wide" onClick={() => setShowAllLineup(!showAllLineup)} aria-expanded={showAllLineup}>
                      {showAllLineup ? 'Show Fewer' : `Show All ${matchingDealers.length}`}
                      {showAllLineup ? <ChevronUp style={{ width: 14, height: 14 }} /> : <ChevronDown style={{ width: 14, height: 14 }} />}
                    </SatinButton>
                  )}
                </SatinPanel>

                {/* On Break */}
                <SatinPanel as="section" depth="raised" className="dr-panel" aria-label="On Break">
                  <div className="dr-head">
                    <div className="dr-section-title">
                      <Coffee style={{ width: 15, height: 15 }} /> On Break <span className="dr-count">{breakDealers.length}</span>
                    </div>
                  </div>
                  {breakDealers.length === 0 ? (
                    <div className="dr-empty">No Dealers On Break</div>
                  ) : (
                    breakDealers.map(d => (
                      <div key={d.id} className="dr-line">
                        <div className="dr-pos rest"><Coffee style={{ width: 14, height: 14 }} /></div>
                        <div className="dr-line__who">
                          <div className="dr-line__name">{d.name || d.display_name}</div>
                          {d.break_started_at && (
                            <div className="dr-line__sub">
                              On Break {formatDownClock(minutesSince(d.break_started_at, now))}
                              {/* A break-table break ends by itself; say when. */}
                              {d.break_ends_at && now && (
                                <b data-testid="break-table-back-in">
                                  {' '}· Back In {Math.max(0, Math.ceil((new Date(d.break_ends_at).getTime() - now) / 60000))}m
                                </b>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="dr-line__keys">
                          <SatinButton variant="primary"
                            type="button"
                            onClick={() => returnFromBreak(d.id)}
                            disabled={actionLoading === d.id}
                            className="px-3 inline-flex items-center"
                          >
                            <RotateCcw style={{ width: 14, height: 14 }} /> Return
                          </SatinButton>
                          <SatinButton variant="secondary"
                            type="button"
                            onClick={() => clockOffDealer(d)}
                            disabled={actionLoading === d.id}
                            className="px-3 inline-flex items-center"
                          >
                            Off
                          </SatinButton>
                        </div>
                      </div>
                    ))
                  )}

                  {/* Off Duty (Collapsible) */}
                  {offDutyDealers.length > 0 && (
                    <>
                      <SatinButton variant="ghost"
                        type="button"
                        className="dr-wide"
                        onClick={() => setShowOffDuty(!showOffDuty)}
                        aria-expanded={showOffDuty}
                      >
                        <span>Off Duty ({offDutyDealers.length})</span>
                        {showOffDuty ? <ChevronUp style={{ width: 14, height: 14 }} /> : <ChevronDown style={{ width: 14, height: 14 }} />}
                      </SatinButton>
                      {showOffDuty && (
                        <div style={{ marginTop: 8 }}>
                          {offDutyDealers.map(d => (
                            <div key={d.id} className="dr-line">
                              <div className="dr-pos rest"><Power style={{ width: 14, height: 14 }} /></div>
                              <div className="dr-line__who">
                                <div className="dr-line__name">{d.name || d.display_name}</div>
                              </div>
                              <div className="dr-line__keys">
                                <SatinButton variant="primary"
                                  type="button"
                                  onClick={() => returnFromBreak(d.id)}
                                  disabled={actionLoading === d.id}
                                  className="px-3 inline-flex items-center"
                                >
                                  Clock On
                                </SatinButton>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </SatinPanel>
              </div>
            </div>
          </div>
        )}
      </main>

      <ConfirmDialog />

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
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
