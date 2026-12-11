/**
 * Spatial Floor Map - Drag-&-Drop Canvas
 * /commander/floor
 *
 * Interactive 2D floor layout mirroring the physical poker room:
 *  - Live per-seat occupancy / meal-break / paused / expired / held dots around every oval
 *  - Active dealer badge and pulsing Floor Call / Chip Fill alert indicators
 *  - Edit Mode with 20px Snap-To-Grid toggle, rotation, Auto-Arrange Grid, and single-batch layout save
 *  - Quick Table Action Sheet (View Table, Dealer View, Open Game, Assign Dealer, Floor Call, Close Table)
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  RefreshCw, Users, Loader2, Lock, Unlock, Save, AlertTriangle, Activity,
  ZoomIn, ZoomOut, RotateCw, Grid, LayoutGrid, Bell, Check
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { hasPermission } from '../../src/lib/commander/roleGuard';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { createFloorRefresh } from '../../src/lib/commander/floorRefresh';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../src/hooks/useClientNow';
import { apiData, asArray } from '../../src/lib/commander/apiShape';
import { getTableHeatmapStyle } from '../../src/components/commander/floor/FloorHeatmapBar';
import { SEAT_STATES, SEAT_STATE_ORDER, seatStateInfo, seatAriaLabel } from '../../src/lib/commander/floorLabels';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import FloorDataStatus from '../../src/components/commander/shared/FloorDataStatus';
import { legibleText, isSdBlue } from '../../src/lib/commander/sdBlue';

const FloorTableActionSheet = dynamic(
  () => import('../../src/components/commander/tables/FloorTableActionSheet'),
  { ssr: false }
);

const FloorHeatmapBar = dynamic(
  () => import('../../src/components/commander/floor/FloorHeatmapBar'),
  { ssr: false }
);

const TableDemandAdvisorPanel = dynamic(
  () => import('../../src/components/commander/floor/TableDemandAdvisorPanel'),
  { ssr: false }
);
const TableBalanceAdvisorDrawer = dynamic(
  () => import('../../src/components/commander/floor/TableBalanceAdvisorDrawer'),
  { ssr: false }
);

const STATUS_CONFIG = {
  in_use: { color: '#F2F7FF', glow: '0 0 12px rgba(45, 83, 211,0.45)', label: 'Active' },
  available: { color: '#F2F7FF', glow: '0 0 8px rgba(45, 83, 211,0.3)', label: 'Open' },
  reserved: { color: '#F2F7FF', glow: '0 0 8px rgba(45, 83, 211,0.35)', label: 'Reserved' },
  maintenance: { color: '#9FB3C8', glow: '0 0 6px rgba(159,179,200,0.2)', label: 'Maintenance' },
  breaking: { color: '#EF4444', glow: '0 0 8px rgba(239,68,68,0.35)', label: 'Breaking' },
};

const GAME_COLORS = {
  NLH: '#2D53D3',
  PLO: '#2D53D3',
  PLO5: '#2D53D3',
  MIXED: '#2D53D3',
  TOURNAMENT: '#2D53D3',
  OMAHA: '#EF4444',
  NLO: '#2D53D3',
};

const TABLE_WIDTH = 166;
const TABLE_HEIGHT = 112;
const GRID_COLS = 5;
const GRID_SNAP_PX = 20;

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

function getDealerInitials(name) {
  if (!name) return '';
  const parts = String(name).trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 6);
  return `${parts[0]} ${parts[1].charAt(0)}.`;
}

function formatCallBadge(reason) {
  if (!reason) return 'Floor Call';
  if (reason === 'chip_fill') return 'Chip Fill';
  if (reason === 'buyin') return 'Buy-In';
  if (reason === 'security') return 'Security';
  if (reason === 'dispute') return 'Ruling';
  if (reason === 'dealer_relief') return 'Relief';
  return 'Floor Call';
}

export default function FloorMap() {
  const router = useRouter();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-floor'); }, []);

  const canvasRef = useRef(null);
  const handledTableLink = useRef(null);
  const mapRefresh = useRef(null);
  const dirtyTables = useRef(new Map());
  const persistedLayout = useRef(new Map());
  const layoutVersion = useRef(0);
  const savedLayout = useRef({ positions: {}, rotations: {} });

  const [tables, setTables] = useState([]);
  const [waitlists, setWaitlists] = useState({});
  const [sessionsMap, setSessionsMap] = useState({}); // table_number -> sessions[]
  const [dealerMap, setDealerMap] = useState({}); // table_number -> dealer_name
  const [dealersList, setDealersList] = useState([]);
  const [floorCallsMap, setFloorCallsMap] = useState({}); // table_number -> active calls[]
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [missingFeeds, setMissingFeeds] = useState([]);
  const [editMode, setEditMode] = useState(false);
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [venueId, setVenueId] = useState(null);
  const lastGood = useLastGoodData();
  const { succeed: markLoaded, fail: keepLastGood } = lastGood;
  const [selectedTableId, setSelectedTableId] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [heatmapMode, setHeatmapMode] = useState('normal');
  const [showDemandAdvisor, setShowDemandAdvisor] = useState(false);
  const [showBalanceAdvisor, setShowBalanceAdvisor] = useState(false);

  // Minute-precision hydration-safe clock (avoids 1s full-canvas re-renders)
  const [now] = useClientNow({ intervalMs: 15000 });

  // Drag state
  const [draggingId, setDraggingId] = useState(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [positions, setPositions] = useState({}); // { table_id: { x, y } }
  const [rotations, setRotations] = useState({}); // { table_id: degrees }
  const [hasChanges, setHasChanges] = useState(false);
  const [toast, setToast] = useState(null);

  const stageTable = useCallback(id => {
    if (!dirtyTables.current.has(id)) dirtyTables.current.set(id, persistedLayout.current.get(id));
    setHasChanges(true);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Auth guard (never return Promise from useEffect)
  useEffect(() => {
    try {
      const staff = getStaffSession();
      if (!staff) {
        router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      const parsed = JSON.parse(staff);
      if (!parsed.venue_id) {
        router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setCanEdit(hasPermission(parsed, 'manage_games'));
      setVenueId(parsed.venue_id);
    } catch {
      router.push('/commander/login').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  const readMap = useCallback(async (signal) => {
    if (!venueId) return;
    const outdated = () => signal.aborted;
    const sigOpt = { signal };
    const layoutAtReadStart = layoutVersion.current;
    try {
      const [tablesRes, waitlistRes, gamesRes, rotRes, fcRes, dealersRes] = await Promise.all([
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, sigOpt)
          .then((r) => r.json().catch(() => ({ success: false })))
          .catch(() => ({ success: false })),
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, sigOpt)
          .then((r) => r.json().catch(() => ({ success: false })))
          .catch(() => ({ success: false })),
        commanderFetch(`/api/commander/games/venue/${venueId}`, sigOpt)
          .then((r) => r.json().catch(() => ({ success: false })))
          .catch(() => ({ success: false })),
        commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}`, sigOpt)
          .then((r) => r.json().catch(() => ({ success: false })))
          .catch(() => ({ success: false })),
        commanderFetch(`/api/commander/floor-calls?venue_id=${venueId}`, sigOpt)
          .then((r) => r.json().catch(() => ({ success: false })))
          .catch(() => ({ success: false })),
        commanderFetch(`/api/commander/dealers?venue_id=${venueId}`, sigOpt)
          .then((r) => r.json().catch(() => ({ success: false })))
          .catch(() => ({ success: false })),
      ]);

      if (outdated()) return;
      if (!tablesRes?.success || !gamesRes?.success) {
        // After the first load a failed refresh keeps the last map on screen.
        if (!keepLastGood()) setLoadError(extractErr(!tablesRes?.success ? tablesRes : gamesRes, 'Could Not Refresh The Floor Map.'));
        return;
      } else {
        setLoadError(null);
        markLoaded();
      }

      const unavailable = [];
      if (!fcRes?.success) unavailable.push('floor calls');
      if (!waitlistRes?.success) unavailable.push('waitlist');
      if (!rotRes?.success || !dealersRes?.success) unavailable.push('dealers');

      let rawTables = Array.isArray(tablesRes?.data)
        ? tablesRes.data
        : asArray(apiData(tablesRes).tables);

      // Merge game data + seated_count accurately (P0-20 fix)
      const wrappedGames = asArray(apiData(gamesRes).games);
      const gamesArr = wrappedGames.length > 0 ? wrappedGames : asArray(gamesRes?.data);
      const activeGames = gamesArr.filter((g) => g.status === 'running' || g.status === 'waiting');

      const gamesByTable = new Map(activeGames.map(game => [game.table_id, game]));
      rawTables = rawTables.map((t) => {
        const game = gamesByTable.get(t.id);
        const seatsLen = Array.isArray(t.seats) ? t.seats.length : 0;
        const baseSeated = Math.max(t.seated_count || 0, seatsLen);
        if (game) {
          return {
            ...t,
            status: 'in_use',
            active_game_id: game.id,
            game_type: (game.game_type || t.game_type || '').toUpperCase(),
            stakes: game.stakes || t.stakes || '',
            current_players: Math.max(game.current_players || 0, baseSeated),
            max_players: game.max_players || t.max_seats || 9,
            game_started_at: game.started_at || game.created_at,
          };
        }
        return {
          ...t,
          current_players: Math.max(t.current_players || 0, baseSeated),
        };
      });

      setTables(rawTables);

      // Sync saved positions & rotations from server whenever there are no unsaved local edits
      const posMap = {};
      const rotMap = {};
      const persisted = new Map();
      rawTables.forEach((t, idx) => {
        persisted.set(t.id, {
          position_x: t.position_x == null ? null : Number(t.position_x),
          position_y: t.position_y == null ? null : Number(t.position_y),
          rotation: t.rotation == null ? null : Number(t.rotation),
        });
        if (t.position_x != null && t.position_y != null) {
          posMap[t.id] = { x: Number(t.position_x), y: Number(t.position_y) };
        } else {
          const col = idx % GRID_COLS;
          const row = Math.floor(idx / GRID_COLS);
          posMap[t.id] = { x: 40 + col * 200, y: 40 + row * 160 };
        }
        rotMap[t.id] = Number(t.rotation) || 0;
      });

      if (layoutAtReadStart === layoutVersion.current) {
        savedLayout.current = { positions: posMap, rotations: rotMap };
        persistedLayout.current = persisted;
        setPositions((prev) => {
          if (dirtyTables.current.size === 0) return posMap;
          const merged = { ...posMap };
          dirtyTables.current.forEach((_, dirtyId) => {
            if (prev[dirtyId]) merged[dirtyId] = prev[dirtyId];
          });
          return merged;
        });
        setRotations((prev) => {
          if (dirtyTables.current.size === 0) return rotMap;
          const merged = { ...rotMap };
          dirtyTables.current.forEach((_, dirtyId) => {
            if (prev[dirtyId] !== undefined) merged[dirtyId] = prev[dirtyId];
          });
          return merged;
        });
      }

      // Waitlist counts
      if (waitlistRes?.success) {
        const grouped = {};
        const arr = Array.isArray(waitlistRes.data) ? waitlistRes.data : [];
        arr.filter((w) => w.status === 'waiting').forEach((w) => {
          const g = (w.game_type || 'Unknown').toUpperCase();
          grouped[g] = (grouped[g] || 0) + 1;
        });
        setWaitlists(grouped);
      }

      // Active dealers map
      if (rotRes?.success) {
        const rots = asArray(apiData(rotRes).rotations).length > 0
          ? asArray(apiData(rotRes).rotations)
          : asArray(rotRes?.data);
        const dMap = {};
        rots.forEach((r) => {
          if (r.table_number && !r.ended_at) {
            dMap[r.table_number] = r.dealer_name || r.commander_dealers?.name || 'Dealer';
          }
        });
        setDealerMap(dMap);
      }

      // Active floor calls per table
      if (fcRes?.success) {
        const directCalls = asArray(fcRes?.data);
        const fcList = directCalls.length > 0 ? directCalls : asArray(apiData(fcRes).calls);
        const fcMap = {};
        fcList.forEach((c) => {
          if (c.table_number && ['pending', 'acknowledged', 'en_route'].includes(c.status || 'pending')) {
            if (!fcMap[c.table_number]) fcMap[c.table_number] = [];
            fcMap[c.table_number].push(c);
          }
        });
        setFloorCallsMap(fcMap);
      }

      // Dealers roster for Assign Dealer sheet
      if (dealersRes?.success) {
        const dList = asArray(apiData(dealersRes).dealers).length > 0
          ? asArray(apiData(dealersRes).dealers)
          : asArray(dealersRes?.data);
        setDealersList(dList);
      }

      // Batched live sessions for per-seat dots around active ovals
      const activeNums = rawTables
        .filter((t) => t.status === 'in_use')
        .map((t) => t.table_number ?? t.number)
        .filter((n) => n !== undefined && n !== null);
      if (activeNums.length > 0) {
        try {
          const batchJson = await commanderFetchJSON(
            `/api/commander/dealer/sessions-batch?tables=${activeNums.join(',')}&venue_id=${venueId}`,
            sigOpt
          );
          if (outdated()) return;
          if (batchJson?.success && batchJson.data && typeof batchJson.data === 'object') {
            setSessionsMap(batchJson.data);
          } else unavailable.push('seat sessions');
        } catch { unavailable.push('seat sessions'); }
      } else {
        setSessionsMap({});
      }
      if (!outdated()) setMissingFeeds(unavailable);
    } catch (err) {
      if (!outdated() && err?.name !== 'AbortError') {
        console.warn('Floor fetch error:', err);
        if (!keepLastGood()) setLoadError('Failed To Load Floor Map. Tap To Retry.');
      }
    } finally {
      if (!outdated()) setLoading(false);
    }
  }, [venueId, markLoaded, keepLastGood]);

  const fetchAll = useCallback(() => mapRefresh.current?.refresh(), []);

  useEffect(() => {
    if (!venueId) return;
    const reader = createFloorRefresh(readMap);
    mapRefresh.current = reader;
    setSaving(false);
    fetchAll();
    const poll = setInterval(fetchAll, 30000);
    return () => {
      mapRefresh.current = null;
      reader.stop();
      clearInterval(poll);
    };
  }, [venueId, readMap, fetchAll]);

  useCommanderSync(venueId, fetchAll, { entities: ['tables', 'games', 'waitlist', 'dealers', 'floor_calls'] });

  const savePositions = async () => {
    const updates = Array.from(dirtyTables.current)
      .filter(([id, expected]) => expected && positions[id])
      .map(([id, expected]) => ({
        id,
        position_x: Math.round(positions[id].x),
        position_y: Math.round(positions[id].y),
        rotation: rotations[id] || 0,
        expected,
      }));

    if (updates.length === 0) {
      setHasChanges(false);
      return;
    }

    setSaving(true);
    setDraggingId(null);
    const reader = mapRefresh.current;
    try {
      const res = await commanderFetch('/api/commander/tables', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, updates }),
      });
      const json = await res.json().catch(() => ({}));
      if (reader !== mapRefresh.current) return;
      if (res.status !== 409 && (!res.ok || !json.success)) {
        setToast({ type: 'error', text: extractErr(json, 'Failed To Save Floor Layout') });
        return;
      }
      const receipt = apiData(json);
      const failed = asArray(receipt.failedIds);
      const completeReceipt = Number.isInteger(receipt.updated) &&
        receipt.failed === failed.length && receipt.updated + failed.length === updates.length &&
        new Set(failed).size === failed.length && failed.every(id => updates.some(update => update.id === id));
      if (completeReceipt && receipt.updated > 0) {
        layoutVersion.current += 1;
        for (const { id, expected: _expected, ...layout } of updates) {
          if (!failed.includes(id)) {
            dirtyTables.current.delete(id);
            persistedLayout.current.set(id, layout);
            savedLayout.current.positions[id] = { x: layout.position_x, y: layout.position_y };
            savedLayout.current.rotations[id] = layout.rotation;
          }
        }
      }
      if (!completeReceipt || failed.length > 0) {
        const conflict = receipt?.conflictIds?.length > 0;
        fetchAll();
        setToast({ type: 'error', text: conflict
          ? 'The Saved Layout Changed. Discard Conflicting Edits Before Editing Those Tables Again.'
          : 'Some Table Positions Could Not Be Saved. Review The Layout And Retry.' });
        return;
      }
      dirtyTables.current.clear();
      setHasChanges(false);
      setSaved(true);
      setToast({ type: 'success', text: `Saved Layout (${updates.length} ${updates.length === 1 ? 'Table' : 'Tables'})` });
      busEmit.celebration('confetti');
      setTimeout(() => setSaved(false), 2500);
      broadcastChange('tables');
      fetchAll();
    } catch (err) {
      if (reader !== mapRefresh.current) return;
      console.warn('Save error:', err);
      setToast({ type: 'error', text: 'Action Failed: Save Layout. Please Try Again.' });
    } finally {
      if (reader === mapRefresh.current) setSaving(false);
    }
  };

  // Auto-Arrange Grid helper in Edit Mode
  const handleAutoArrange = () => {
    const nextPos = {};
    const nextRot = {};
    const sorted = [...tables].sort((a, b) => (a.table_number || 0) - (b.table_number || 0));
    sorted.forEach((t, idx) => {
      const col = idx % GRID_COLS;
      const row = Math.floor(idx / GRID_COLS);
      nextPos[t.id] = { x: 40 + col * 200, y: 40 + row * 160 };
      nextRot[t.id] = 0;
      stageTable(t.id);
    });
    setPositions(nextPos);
    setRotations(nextRot);
    setToast({ type: 'success', text: 'Grid Arranged. Tap Save To Persist.' });
  };

  // Drag handlers - works for both mouse and touch
  const getEventPos = (e) => {
    if (e.touches && e.touches.length > 0) {
      return { clientX: e.touches[0].clientX, clientY: e.touches[0].clientY };
    }
    return { clientX: e.clientX, clientY: e.clientY };
  };

  const handleDragStart = (e, tableId) => {
    if (!editMode || saving) return;
    e.preventDefault();
    const pos = positions[tableId] || { x: 0, y: 0 };
    const { clientX, clientY } = getEventPos(e);
    const canvasRect = canvasRef.current?.getBoundingClientRect();
    const scrollTop = canvasRef.current?.scrollTop || 0;
    const scrollLeft = canvasRef.current?.scrollLeft || 0;
    setDraggingId(tableId);
    setDragOffset({
      x: clientX - (canvasRect?.left || 0) + scrollLeft - pos.x * zoom,
      y: clientY - (canvasRect?.top || 0) + scrollTop - pos.y * zoom,
    });
  };

  const handleDragMove = useCallback((e) => {
    if (!draggingId || !canvasRef.current) return;
    e.preventDefault();
    const { clientX, clientY } = getEventPos(e);
    const canvasRect = canvasRef.current.getBoundingClientRect();
    const scrollTop = canvasRef.current.scrollTop || 0;
    const scrollLeft = canvasRef.current.scrollLeft || 0;
    let newX = Math.max(0, (clientX - canvasRect.left + scrollLeft - dragOffset.x) / zoom);
    let newY = Math.max(0, (clientY - canvasRect.top + scrollTop - dragOffset.y) / zoom);
    if (snapToGrid) {
      newX = Math.round(newX / GRID_SNAP_PX) * GRID_SNAP_PX;
      newY = Math.round(newY / GRID_SNAP_PX) * GRID_SNAP_PX;
    }
    if (saving) return;
    stageTable(draggingId);
    setPositions((prev) => ({
      ...prev,
      [draggingId]: { x: newX, y: newY },
    }));
  }, [draggingId, dragOffset, zoom, snapToGrid, saving, stageTable]);

  const handleDragEnd = useCallback(() => {
    setDraggingId(null);
  }, []);

  useEffect(() => {
    if (!draggingId) return;
    window.addEventListener('mousemove', handleDragMove);
    window.addEventListener('mouseup', handleDragEnd);
    window.addEventListener('touchmove', handleDragMove, { passive: false });
    window.addEventListener('touchend', handleDragEnd);
    window.addEventListener('touchcancel', handleDragEnd);
    return () => {
      window.removeEventListener('mousemove', handleDragMove);
      window.removeEventListener('mouseup', handleDragEnd);
      window.removeEventListener('touchmove', handleDragMove);
      window.removeEventListener('touchend', handleDragEnd);
      window.removeEventListener('touchcancel', handleDragEnd);
    };
  }, [draggingId, handleDragMove, handleDragEnd]);

  // Computed stats
  const activeTables = tables.filter((t) => t.status === 'in_use');
  const cashActive = activeTables.filter((t) => (t.mode || t.table_purpose || 'cash') !== 'tournament').length;
  const tournamentActive = activeTables.filter((t) => (t.mode || t.table_purpose) === 'tournament').length;
  const openCount = tables.filter((t) => t.status === 'available').length;
  const totalSeats = tables.reduce((s, t) => s + (t.max_seats || 9), 0);
  const occupiedSeats = tables.reduce((s, t) => s + (t.current_players || 0), 0);
  const totalWaiting = Object.values(waitlists || {}).reduce((s, n) => s + n, 0);
  const totalActiveCalls = Object.values(floorCallsMap || {}).reduce((s, arr) => s + arr.length, 0);

  const getLowTimeCount = (table) => {
    const tNum = table.table_number ?? table.number;
    const tableSessions = asArray(sessionsMap[tNum]);
    let count = 0;
    for (const sess of tableSessions) {
      if (sess.is_tournament) continue;
      const rem = sess.time_remaining;
      if ((rem != null && Number.isFinite(Number(rem)) && Number(rem) < 900) || sess.is_expired || sess.is_critical) {
        count += 1;
      }
    }
    return count;
  };

  const openSeatsTotal = tables
    .filter((t) => t.status !== 'maintenance' && t.status !== 'breaking')
    .reduce((s, t) => s + Math.max(0, (t.max_seats || 9) - (t.current_players || 0)), 0);
  const lowTimeTablesCount = tables.reduce((s, t) => s + (getLowTimeCount(t) > 0 ? 1 : 0), 0);
  const occupancyPct = totalSeats > 0 ? Math.round((occupiedSeats / totalSeats) * 100) : 0;
  const heatmapSummary = {
    activeTables: activeTables.length,
    openSeats: openSeatsTotal,
    floorCalls: totalActiveCalls,
    lowTimeTables: lowTimeTablesCount,
    occupancyPct,
    totalTables: tables.length,
  };

  const selectedTable = tables.find((t) => t.id === selectedTableId) || null;

  // Resolve incoming IDs only against the authenticated room's current table list.
  useEffect(() => {
    const id = router.query.tableId;
    if (!id) { handledTableLink.current = null; return; }
    if (loading || loadError || !router.isReady || typeof id !== 'string') return;
    if (handledTableLink.current === id) return;
    handledTableLink.current = id;
    const match = tables.find(table => String(table.id) === id);
    if (match) setSelectedTableId(match.id);
    else setToast({ type: 'error', text: 'Table Unavailable In This Room.' });
  }, [router.query.tableId, router.isReady, tables, loading, loadError]);

  useEffect(() => {
    if (!selectedTableId) return;
    const node = document.getElementById(`floor-table-${selectedTableId}`);
    const canvas = canvasRef.current;
    if (canvas && node) {
      canvas.scrollTo({
        left: node.offsetLeft - (canvas.clientWidth - node.offsetWidth) / 2,
        top: node.offsetTop - (canvas.clientHeight - node.offsetHeight) / 2,
      });
    }
  }, [selectedTableId, zoom]);

  const getElapsed = (startedAt) => {
    if (!startedAt || !now) return '';
    const diff = Math.floor((now - new Date(startedAt)) / 1000);
    if (diff < 0) return '';
    const h = Math.floor(diff / 3600);
    const m = Math.floor((diff % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  };

  // Compute seat dot statuses for a table oval
  const getSeatDots = (table) => {
    const maxSeats = table.max_seats || 9;
    const tNum = table.table_number ?? table.number;
    const tableSessions = sessionsMap[tNum] || [];
    const heldMap = (table.features && typeof table.features.held_seats === 'object' && table.features.held_seats) || {};
    const occupiedSeatsFallback = new Set(
      (Array.isArray(table.seats) ? table.seats : [])
        .filter((s) => s.status === 'occupied')
        .map((s) => Number(s.seat_number))
    );

    const knownOccupied = new Set([...occupiedSeatsFallback, ...tableSessions.map(session => Number(session.seat_number))]);
    const seatsUnconfirmed = knownOccupied.size < (table.current_players || 0) || missingFeeds.includes('seat sessions');
    const dots = [];
    for (let s = 1; s <= maxSeats; s++) {
      const sess = tableSessions.find((item) => Number(item.seat_number) === s);
      let seatState = seatsUnconfirmed ? 'Unconfirmed' : 'Open';
      if (sess) {
        const st = sess.session_status || sess.status || 'active';
        if (st === 'meal_break' || st === 'paused') seatState = 'Break';
        else if (sess.is_expired || sess.is_critical) seatState = 'Alert';
        else seatState = 'Seated';
      } else if (occupiedSeatsFallback.has(s)) {
        seatState = 'Seated';
      } else if (heldMap[String(s)]) {
        seatState = 'Held';
      }
      const info = seatStateInfo(seatState);
      const angle = ((s - 1) / maxSeats) * 2 * Math.PI - Math.PI / 2;
      dots.push({
        seat: s,
        state: seatState,
        color: legibleText(info.color),
        shape: info.shape,
        mark: info.mark,
        leftPct: 50 + 49 * Math.cos(angle),
        topPct: 50 + 49 * Math.sin(angle),
      });
    }
    return dots;
  };

  const canvasWidth = Math.max(1060, ...Object.values(positions || {}).map((p) => p.x + TABLE_WIDTH + 80));
  const canvasHeight = Math.max(640, ...Object.values(positions || {}).map((p) => p.y + TABLE_HEIGHT + 80));

  const fitRoom = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setZoom(Math.min(1, canvas.clientWidth / canvasWidth, canvas.clientHeight / canvasHeight));
    canvas.scrollTo(0, 0);
  };

  return (
    <CommanderLayout title="Floor Map" backHref="/commander/dashboard?card=floor">
      <SEOHead title="Commander - Floor Map" description="Spatial Poker Room Floor Map." noindex={true} />
      <div style={{ minHeight: '100vh', background: '#040D18', color: '#F2F7FF', fontFamily: 'Inter, sans-serif', display: 'flex', flexDirection: 'column' }}>

        {/* Top bar */}
        <div data-page-bar="" style={{ padding: '6px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, background: '#0A1829', borderBottom: '1px solid #2A4560', flexShrink: 0 }}>
          <p role="status" style={{ fontSize: 12, color: '#BDD0E2', fontWeight: 600, margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Activity size={14} color="#F2F7FF" aria-hidden="true" />
            {loading ? 'Loading Floor Map…' : loadError ? 'Floor Map Unavailable' : <>{formatClientTime(now, { hour: 'numeric', minute: '2-digit' })} · {tables.length} Tables</>}
          </p>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" disabled={!tables.length} onClick={fitRoom} style={{ ...btnStyle, width: 'auto', padding: '0 10px' }}>
              Fit Room
            </button>
            {/* Zoom controls (44px touch targets) */}
            <button type="button" onClick={() => setZoom((z) => Math.min(z, Math.max(0.1, +(z - 0.1).toFixed(1))))} aria-label="Zoom Out" style={btnStyle}>
              <ZoomOut size={16} color="#BDD0E2" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              aria-label="Reset Zoom To 100 Percent"
              style={{ ...btnStyle, width: 'auto', padding: '0 10px', fontSize: 12, fontWeight: 700, color: '#BDD0E2' }}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button type="button" onClick={() => setZoom((z) => Math.min(1.5, +(z + 0.1).toFixed(1)))} aria-label="Zoom In" style={btnStyle}>
              <ZoomIn size={16} color="#BDD0E2" />
            </button>

            <div style={{ width: 1, height: 24, background: '#2A4560', margin: '0 2px' }} />

            {/* Snap-To-Grid & Auto-Arrange (Edit Mode) */}
            {editMode && (
              <>
                <button
                  type="button"
                  onClick={() => setSnapToGrid((v) => !v)}
                  aria-label="Toggle Snap-To-Grid"
                  style={{
                    ...btnStyle,
                    width: 'auto',
                    padding: '0 10px',
                    gap: 5,
                    background: snapToGrid ? 'rgba(45,83,211,0.18)' : '#0A1829',
                    border: `1px solid ${snapToGrid ? '#2D53D3' : '#2A4560'}`,
                    color: legibleText(snapToGrid ? '#F2F7FF' : '#BDD0E2'),
                    fontSize: 12,
                    fontWeight: 700,
                  }}
                >
                  <Grid size={14} /> Snap-To-Grid
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleAutoArrange}
                  aria-label="Auto-Arrange Grid"
                  style={{ ...btnStyle, width: 'auto', padding: '0 10px', gap: 5, color: '#BDD0E2', fontSize: 12, fontWeight: 700 }}
                >
                  <LayoutGrid size={14} /> Auto-Arrange
                </button>
              </>
            )}

            {/* Edit/View toggle */}
            {canEdit && <button
              type="button"
              disabled={loading || Boolean(loadError) || saving || (editMode && hasChanges)}
              onClick={() => { setEditMode(!editMode); setSelectedTableId(null); }}
              title={editMode ? 'Lock Layout' : 'Unlock To Edit'}
              aria-label={editMode ? 'Lock Layout' : 'Unlock To Edit'}
              style={{
                ...btnStyle, width: 'auto', padding: '0 12px', gap: 6,
                background: editMode ? 'rgba(45,83,211,0.16)' : '#0A1829',
                border: `1px solid ${editMode ? '#2D53D3' : '#2A4560'}`,
              }}
            >
              {editMode ? <Unlock size={18} color="#F2F7FF" /> : <Lock size={18} color="#9FB3C8" />}
              {editMode ? 'Lock Layout' : 'Edit Layout'}
            </button>}

            {editMode && hasChanges && (
              <button type="button" disabled={saving} style={{ ...btnStyle, width: 'auto', padding: '0 12px' }}
                onClick={() => {
                  dirtyTables.current.clear();
                  setPositions(savedLayout.current.positions);
                  setRotations(savedLayout.current.rotations);
                  setHasChanges(false);
                  setEditMode(false);
                  fetchAll();
                }}>
                Discard Edits
              </button>
            )}
            {/* Save button */}
            {editMode && hasChanges && (
              <button
                type="button"
                onClick={savePositions}
                disabled={saving || Boolean(loadError)}
                style={{ ...btnStyle, width: 'auto', background: '#2D53D3', border: '1px solid #2D53D3', padding: '0 14px', gap: 5 }}
              >
                {saving ? <Loader2 size={14} color="#fff" style={{ animation: 'spin 1s linear infinite' }} /> : <Save size={14} color="#fff" />}
                <span style={{ fontSize: 12, fontWeight: 700, color: '#fff' }}>{saving ? 'Saving...' : 'Save Layout'}</span>
              </button>
            )}
            {saved && (
              <span style={{ fontSize: 12, color: '#F2F7FF', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Check size={14} /> Saved
              </span>
            )}

            <button
              type="button"
              onClick={() => setShowBalanceAdvisor((v) => !v)}
              aria-expanded={showBalanceAdvisor}
              aria-label="Toggle Table Balance Advisor"
              style={{
                ...btnStyle,
                width: 'auto',
                padding: '0 10px',
                gap: 5,
                background: showBalanceAdvisor ? 'rgba(45,83,211,0.18)' : '#0A1829',
                border: `1px solid ${showBalanceAdvisor ? '#2D53D3' : '#2A4560'}`,
                color: legibleText(showBalanceAdvisor ? '#F2F7FF' : '#F2F7FF'),
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              Balance
            </button>

            <button
              type="button"
              onClick={() => setShowDemandAdvisor((v) => !v)}
              aria-expanded={showDemandAdvisor}
              aria-label="Toggle Demand Advisor"
              style={{
                ...btnStyle,
                width: 'auto',
                padding: '0 10px',
                gap: 5,
                background: showDemandAdvisor ? 'rgba(45,83,211,0.18)' : '#0A1829',
                border: `1px solid ${showDemandAdvisor ? '#2D53D3' : '#2A4560'}`,
                color: legibleText(showDemandAdvisor ? '#F2F7FF' : '#F2F7FF'),
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <Activity size={14} aria-hidden="true" /> Demand Advisor
            </button>

            <button type="button" onClick={() => fetchAll()} style={btnStyle} aria-label="Refresh Floor Map">
              <RefreshCw size={15} color="#BDD0E2" />
            </button>
            <PageHelp
              title="Floor Map"
              summary="A Live Map Of The Room Laid Out Like The Real Floor. Each Table Oval Shows Live Seat Dots, Active Dealer, And Pulsing Floor Call Alerts. Tap Any Table For Quick Actions Or Unlock The Padlock To Drag, Snap-To-Grid, And Save Layout."
            />
          </div>
        </div>

        {!loadError && !editMode && tables.length > 0 && <label className="px-4 py-2 flex items-center gap-3 text-sm text-[#BDD0E2]">
          Find Table
          <select style={{ maxWidth: '100%', minWidth: 0, minHeight: 44 }} value={selectedTableId ?? ''} onChange={event => setSelectedTableId(tables.find(t => String(t.id) === event.target.value)?.id ?? null)} className="rounded-lg border border-[#445E77] bg-[#10263a] px-3 py-2 text-white">
            <option value="">Select A Table</option>
            {tables.map(t => <option key={t.id} value={t.id}>{t.table_number ?? t.number}{t.table_name && t.table_name !== `Table ${t.table_number ?? t.number}` ? ` · ${t.table_name}` : ''}</option>)}
          </select>
        </label>}

        {missingFeeds.length > 0 && !loadError && <p role="status" className="px-4 py-2 text-sm text-white">
          Could Not Refresh {missingFeeds.join(', ')}. Refresh The Floor Map To Retry.
        </p>}
        {!loading && !loadError && <>
        {/* Stats & Legend strip */}
        <div style={{ padding: '8px 16px', display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', background: '#040D18', borderBottom: '1px solid #2A4560', flexShrink: 0 }}>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
            <StatPill label="Cash" value={cashActive} color="#F2F7FF" />
            <StatPill label="Tourney" value={tournamentActive} color="#F2F7FF" />
            <StatPill label="Open" value={openCount} color="#F2F7FF" />
            <StatPill label="Seats" value={`${occupiedSeats}/${totalSeats}`} color="#F2F7FF" />
            {totalWaiting > 0 && <StatPill label="Waiting" value={totalWaiting} color="#F2F7FF" />}
            {totalActiveCalls > 0 && <StatPill label="Floor Calls" value={totalActiveCalls} color="#EF4444" />}
            {Object.entries(waitlists || {}).map(([g, c]) => (
              <span key={g} style={{ fontSize: 11, color: '#F2F7FF', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                <AlertTriangle size={11} /> {g}: {c}
              </span>
            ))}
          </div>
          <div aria-label="Seat Legend" role="group" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', fontSize: 11, color: '#9FB3C8' }}>
            {SEAT_STATE_ORDER.map((state) => (
              <span key={state} data-seat-legend={state} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <SeatMark dot={{ state, ...SEAT_STATES[state] }} legend />
                {SEAT_STATES[state].label}
              </span>
            ))}
          </div>
        </div>

        {/* Heatmap Controls & Live Room Summary */}
        {!missingFeeds.length && <FloorHeatmapBar
          mode={heatmapMode}
          onModeChange={setHeatmapMode}
          summary={heatmapSummary}
        />}
        </>}

        {/* Lazy-Loaded Smart Table-Starter Demand Advisor */}
        {showDemandAdvisor && venueId && (
          <div style={{ padding: '10px 16px', background: '#040D18', borderBottom: '1px solid #2A4560', flexShrink: 0 }}>
            <TableDemandAdvisorPanel
              venueId={venueId}
              compact
              onClose={() => setShowDemandAdvisor(false)}
            />
          </div>
        )}

        {/* Lazy-Loaded Cash Must-Move & Table Balance Advisor */}
        {showBalanceAdvisor && venueId && (
          <div style={{ padding: '10px 16px', background: '#040D18', borderBottom: '1px solid #2A4560', flexShrink: 0 }}>
            <TableBalanceAdvisorDrawer
              venueId={venueId}
              onClose={() => setShowBalanceAdvisor(false)}
            />
          </div>
        )}

        <FloorDataStatus lastGood={lastGood} onRetry={() => fetchAll()} />
        {/* Error banner */}
        {loadError && (
          <div style={{
            padding: '10px 16px', background: 'rgba(239,68,68,0.15)', borderBottom: '1px solid #EF444450',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
          }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#EF4444' }}>{loadError}</span>
            <button
              type="button"
              onClick={() => fetchAll()}
              style={{ minHeight: 36, padding: '0 14px', borderRadius: 8, background: '#EF4444', color: '#fff', border: 'none', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}
            >
              Retry
            </button>
          </div>
        )}

        {/* Canvas area */}
        {loading ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Loader2 size={32} color="#F2F7FF" style={{ animation: 'spin 1s linear infinite' }} />
          </div>
        ) : loadError ? null : !tables.length ? (
          <p className="p-4">No Tables In This Room Yet.</p>
        ) : (
          <div
            aria-label="Room Layout" role="region"
            ref={canvasRef}
            style={{
              flex: 'none', height: 'clamp(280px, 62vh, 850px)', width: '100%', minWidth: 0, overflow: 'auto', position: 'relative',
              overscrollBehaviorX: 'contain',
              background: `
                radial-gradient(circle at 50% 50%, rgba(45, 83, 211,0.06) 0%, transparent 70%),
                linear-gradient(rgba(45, 83, 211, 0.04) 1px, transparent 1px),
                linear-gradient(90deg, rgba(45, 83, 211, 0.04) 1px, transparent 1px),
                #040D18
              `,
              backgroundSize: `100% 100%, ${GRID_SNAP_PX * zoom}px ${GRID_SNAP_PX * zoom}px, ${GRID_SNAP_PX * zoom}px ${GRID_SNAP_PX * zoom}px`,
              cursor: editMode ? 'crosshair' : 'default',
            }}
          >
            <div style={{ width: canvasWidth * zoom, height: canvasHeight * zoom, position: 'relative', transformOrigin: '0 0' }}>
              {tables.map((table) => {
                const tNum = table.table_number ?? table.number;
                const status = table.status || 'available';
                const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.available;
                const gameType = (table.game_type || '').toUpperCase();
                const gameColor = GAME_COLORS[gameType] || '#BDD0E2';
                const maxSeats = table.max_seats || 9;
                const occupied = table.current_players || 0;
                const isActive = status === 'in_use';
                const pos = positions[table.id] || { x: 0, y: 0 };
                const rot = rotations[table.id] || 0;
                const isDragging = draggingId === table.id;
                const dealerName = dealerMap[tNum] || '';
                const activeCalls = floorCallsMap[tNum] || [];
                const hasCall = activeCalls.length > 0;
                const seatDots = getSeatDots(table);
                const isSelected = selectedTableId === table.id;
                const lowTimeCount = getLowTimeCount(table);
                const heatmapStyle = getTableHeatmapStyle(heatmapMode, {
                  status,
                  isActive,
                  maxSeats,
                  occupiedSeats: occupied,
                  openSeats: Math.max(0, maxSeats - occupied),
                  lowTimeCount,
                  floorCallCount: activeCalls.length,
                });
                const ovalBorderColor = heatmapStyle.active && heatmapStyle.borderColor
                  ? heatmapStyle.borderColor
                  : (hasCall ? '#EF4444' : isSelected ? '#2D53D3' : cfg.color);
                const ovalBorderSuffix = (heatmapStyle.active || isActive || hasCall || isSelected) ? '' : '88';
                const statusGlow = heatmapStyle.active
                  ? heatmapStyle.glow
                  : hasCall ? '0 0 18px rgba(239,68,68,0.65)' : cfg.glow;
                const ovalBoxShadow = [
                  'var(--sd-key-depth)',
                  isDragging && (heatmapStyle.active || !hasCall) && '0 8px 32px rgba(0,0,0,0.55)',
                  statusGlow,
                ].filter(layer => layer && layer !== 'none').join(', ');

                return (
                  <div
                    key={table.id}
                    id={`floor-table-${table.id}`}
                    role={editMode ? undefined : 'button'}
                    tabIndex={editMode ? undefined : 0}
                    aria-label={editMode ? undefined : `Table ${table.table_number ?? table.number} Details`}
                    aria-describedby={`floor-table-seats-${table.id}`}
                    aria-expanded={editMode ? undefined : isSelected}
                    onKeyDown={event => {
                      if (!editMode && (event.key === 'Enter' || event.key === ' ')) {
                        event.preventDefault();
                        setSelectedTableId(isSelected ? null : table.id);
                      }
                    }}
                    onMouseDown={(e) => handleDragStart(e, table.id)}
                    onTouchStart={(e) => handleDragStart(e, table.id)}
                    onClick={() => {
                      if (!editMode && !draggingId) {
                        setSelectedTableId(isSelected ? null : table.id);
                      }
                    }}
                    style={{
                      position: 'absolute',
                      touchAction: editMode ? 'none' : 'auto',
                      left: pos.x * zoom,
                      top: pos.y * zoom,
                      width: TABLE_WIDTH * zoom,
                      height: TABLE_HEIGHT * zoom,
                      transform: rot ? `rotate(${rot}deg)` : undefined,
                      transformOrigin: 'center center',
                      cursor: editMode ? (isDragging ? 'grabbing' : 'grab') : 'pointer',
                      zIndex: isDragging ? 100 : hasCall ? 20 : (heatmapStyle.active && heatmapStyle.opacity === 1) ? 16 : isSelected ? 15 : isActive ? 2 : 1,
                      opacity: heatmapStyle.opacity,
                      transition: isDragging ? 'none' : 'box-shadow 0.2s, transform 0.25s, opacity 0.2s',
                      userSelect: 'none',
                      WebkitUserSelect: 'none',
                    }}
                  >
                    {/* Live per-seat marks around oval perimeter: shape and letter, not colour alone */}
                    <span id={`floor-table-seats-${table.id}`} className="sr-only">
                      {seatDots.map((dot) => seatAriaLabel(dot.seat, dot.state)).join(', ')}
                    </span>
                    {seatDots.map((dot) => (
                      <SeatMark key={dot.seat} dot={dot} zoom={zoom} />
                    ))}

                    {/* Table oval */}
                    <div
                      data-floor-table-face=""
                      style={{
                        width: '100%', height: '100%',
                        borderRadius: '50%',
                        background: isActive
                          ? 'radial-gradient(ellipse, rgba(16, 78, 128, 0.92) 0%, rgba(10, 24, 41, 0.96) 100%)'
                          : status === 'reserved'
                            ? 'radial-gradient(ellipse, rgba(14, 116, 144, 0.45) 0%, rgba(10, 24, 41, 0.9) 100%)'
                            : status === 'maintenance'
                              ? 'radial-gradient(ellipse, rgba(42, 69, 96, 0.45) 0%, rgba(10, 24, 41, 0.85) 100%)'
                              : 'radial-gradient(ellipse, rgba(19, 42, 66, 0.75) 0%, rgba(10, 24, 41, 0.92) 100%)',
                        border: `2.5px solid ${ovalBorderColor}${ovalBorderSuffix}`,
                        boxShadow: ovalBoxShadow,
                        display: 'flex', flexDirection: 'column',
                        alignItems: 'center', justifyContent: 'center',
                        padding: `${6 * zoom}px`,
                        position: 'relative',
                        overflow: 'hidden',
                      }}
                    >
                      {/* Inner rail accent */}
                      {isActive && (
                        <div style={{
                          position: 'absolute', inset: 4, borderRadius: '50%',
                          border: '1px solid rgba(45, 83, 211, 0.3)',
                          pointerEvents: 'none',
                        }} />
                      )}

                      {/* Table number */}
                      <div style={{ fontSize: Math.max(11, 16 * zoom), fontWeight: 800, color: '#F2F7FF', lineHeight: 1.05, textShadow: '0 1px 3px rgba(0,0,0,0.5)' }}>
                        T{tNum}
                      </div>

                      {/* Game type + stakes (active) or status (idle) */}
                      {isActive && gameType ? (
                        <div style={{ fontSize: Math.max(8, 10 * zoom), fontWeight: 700, color: legibleText(gameColor), marginTop: 2 * zoom }}>
                          {gameType} {table.stakes || ''}
                        </div>
                      ) : (
                        <div style={{ fontSize: Math.max(7, 9 * zoom), fontWeight: 600, color: legibleText(cfg.color), marginTop: 2 * zoom }}>
                          {cfg.label}
                        </div>
                      )}

                      {/* Seat count */}
                      <div style={{ fontSize: Math.max(8, 10 * zoom), color: legibleText(isActive ? '#F2F7FF' : '#9FB3C8'), fontWeight: 700, marginTop: 2 * zoom, display: 'flex', alignItems: 'center', gap: 3 * zoom }}>
                        <Users size={Math.max(8, 10 * zoom)} /> {occupied}/{maxSeats}
                      </div>

                      {/* Tournament badge */}
                      {(table.mode || table.table_purpose) === 'tournament' && (
                        <div style={{
                          position: 'absolute', top: 6 * zoom, right: 14 * zoom,
                          fontSize: Math.max(7, 8 * zoom), fontWeight: 800,
                          color: '#F2F7FF', background: 'rgba(45, 83, 211,0.18)',
                          padding: `${1 * zoom}px ${4 * zoom}px`, borderRadius: 4 * zoom,
                          border: '1px solid rgba(45, 83, 211,0.45)',
                          lineHeight: 1.1,
                        }}>T</div>
                      )}
                    </div>

                    {/* Active Dealer Badge */}
                    {dealerName && (
                      <div style={{
                        position: 'absolute', bottom: -10 * zoom, left: '50%',
                        transform: 'translateX(-50%)',
                        background: '#0A1829', border: '1px solid #2D53D3',
                        borderRadius: 999, padding: `${1.5 * zoom}px ${7 * zoom}px`,
                        fontSize: Math.max(8, 9 * zoom), fontWeight: 700, color: '#F2F7FF',
                        whiteSpace: 'nowrap', zIndex: 8,
                        boxShadow: '0 2px 6px rgba(0,0,0,0.5)',
                        pointerEvents: 'none',
                      }}>
                        D · {getDealerInitials(dealerName)}
                      </div>
                    )}

                    {/* Pulsing Floor Call / Chip Fill Alert Pill */}
                    {hasCall && (
                      <div
                        className="floor-call-pulse"
                        style={{
                          position: 'absolute', top: -12 * zoom, left: '50%',
                          transform: 'translateX(-50%)',
                          background: '#EF4444', border: '1px solid #F2F7FF',
                          borderRadius: 999, padding: `${2 * zoom}px ${8 * zoom}px`,
                          fontSize: Math.max(8, 9 * zoom), fontWeight: 800, color: '#fff',
                          whiteSpace: 'nowrap', zIndex: 12,
                          display: 'flex', alignItems: 'center', gap: 3,
                          boxShadow: '0 0 12px rgba(239,68,68,0.8)',
                          pointerEvents: 'none',
                        }}
                      >
                        <Bell size={Math.max(8, 9 * zoom)} /> {(activeCalls.some(call => call.priority === 'urgent') ? 'Urgent · ' : '') + formatCallBadge(activeCalls[0]?.reason)}{activeCalls.length > 1 ? ` (${activeCalls.length})` : ''}
                      </div>
                    )}

                    {/* Active Heatmap Layer Badge */}
                    {heatmapStyle.active && heatmapStyle.badgeText && !(heatmapMode === 'floor_calls' && hasCall) && (
                      <div
                        style={{
                          position: 'absolute',
                          top: hasCall ? undefined : -12 * zoom,
                          bottom: hasCall ? (dealerName ? -28 * zoom : -12 * zoom) : undefined,
                          left: '50%',
                          transform: 'translateX(-50%)',
                          background: heatmapStyle.badgeColor || '#132A42',
                          border: '1px solid #040D18',
                          borderRadius: 999,
                          padding: `${2 * zoom}px ${8 * zoom}px`,
                          fontSize: Math.max(12, 12 * zoom),
                          fontWeight: 800,
                          color: legibleText(heatmapStyle.badgeTextColor || '#F2F7FF'),
                          whiteSpace: 'nowrap',
                          zIndex: 11,
                          boxShadow: '0 2px 8px rgba(0,0,0,0.55)',
                          pointerEvents: 'none',
                        }}
                      >
                        {heatmapStyle.badgeText}
                      </div>
                    )}

                    {/* Edit mode: drag handle + rotate button */}
                    {editMode && (
                      <>
                        <div style={{
                          position: 'absolute', top: -4, right: -4,
                          width: 14, height: 14, borderRadius: 7,
                          background: '#2D53D3', border: '2px solid #040D18',
                          boxShadow: '0 1px 4px rgba(0,0,0,0.4)', zIndex: 14,
                        }} />
                        <button
                          type="button"
                          disabled={saving}
                          aria-label={`Rotate Table ${tNum}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            stageTable(table.id);
                            setRotations((prev) => ({ ...prev, [table.id]: ((prev[table.id] || 0) + 90) % 360 }));
                          }}
                          onMouseDown={(e) => e.stopPropagation()}
                          onTouchStart={(e) => e.stopPropagation()}
                          style={{
                            position: 'absolute', bottom: -12, right: -6,
                            width: 28, height: 28, borderRadius: 14,
                            background: '#2D53D3', border: '2px solid #040D18',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            cursor: 'pointer', zIndex: 14, padding: 0,
                            boxShadow: '0 2px 6px rgba(0,0,0,0.5)',
                          }}
                        >
                          <RotateCw size={12} color="#fff" />
                        </button>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Lazy-loaded Quick Table Action Sheet (keyed by table ID so switching tables resets internal state) */}
        {selectedTable && !loadError && !editMode && (
          <FloorTableActionSheet
            key={selectedTable.id}
            table={selectedTable}
            venueId={venueId}
            dealerName={dealerMap[selectedTable.table_number ?? selectedTable.number] || ''}
            dealerFeedAvailable={!missingFeeds.includes('dealers')}
            dealers={dealersList}
            heldSeats={Object.keys(selectedTable.features?.held_seats || {}).filter(seat => selectedTable.features.held_seats[seat])}
            activeCalls={floorCallsMap[selectedTable.table_number ?? selectedTable.number] || []}
            elapsed={selectedTable.status === 'in_use' ? getElapsed(selectedTable.game_started_at) : ''}
            statusConfig={STATUS_CONFIG}
            gameColors={GAME_COLORS}
            requestConfirm={requestConfirm}
            onClose={() => setSelectedTableId(null)}
            onSuccess={(msg) => {
              setToast({ type: 'success', text: msg });
              fetchAll();
            }}
            onError={(msg) => setToast({ type: 'error', text: msg })}
          />
        )}

        {/* Edit mode instructions */}
        {editMode && (
          <div style={{
            position: 'fixed', bottom: 16, left: '50%', transform: 'translateX(-50%)',
            background: 'rgba(10, 24, 41, 0.92)', border: '1px solid #2D53D360',
            borderRadius: 12, padding: '8px 20px', zIndex: 40,
            display: 'flex', alignItems: 'center', gap: 8,
            backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
          }}>
            <Unlock size={14} color="#F2F7FF" />
            <span style={{ fontSize: 12, color: '#F2F7FF', fontWeight: 600 }}>
              Drag Tables To Match Your Room Layout · {snapToGrid ? 'Snap-To-Grid On' : 'Free Placement'} · {hasChanges ? 'Unsaved Changes' : 'Saved'}
            </span>
          </div>
        )}
      </div>

      <InlineStyle css={`
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes floorPulse { 0%, 100% { transform: translateX(-50%) scale(1); opacity: 1; } 50% { transform: translateX(-50%) scale(1.08); opacity: 0.85; } }
        .floor-call-pulse { animation: floorPulse 1.4s ease-in-out infinite; }
      `} />

      <ConfirmDialog />

      {/* TOAST */}
      {toast && (
        <div role={toast.type === 'error' ? 'alert' : 'status'} style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#2D53D3' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.45)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss Notification" style={{
            background: 'none', border: 'none', color: '#fff',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
          }}>x</button>
        </div>
      )}
    </CommanderLayout>
  );
}

function StatPill({ label, value, color }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 16, fontWeight: 800, color: legibleText(color) }}>{value}</span>
      <span style={{ fontSize: 10, color: '#9FB3C8', fontWeight: 700, textTransform: 'uppercase' }}>{label}</span>
    </div>
  );
}

/**
 * One seat state drawn so it reads without colour or hover: each state has
 * its own shape (filled circle, ring, dashed ring, square, diamond, triangle)
 * and a one-letter mark. Used on the ovals and in the legend.
 */
function SeatMark({ dot, zoom = 1, legend = false }) {
  const size = legend ? 14 : Math.max(10, 14 * zoom);
  const showMark = legend || size >= 12;
  const filled = dot.shape !== 'ring' && dot.shape !== 'dashed';
  const shapeStyle = {
    circle: { borderRadius: '50%' },
    ring: { borderRadius: '50%', background: '#040D18', border: `2px solid ${dot.color}` },
    dashed: { borderRadius: '50%', background: '#040D18', border: `1.5px dashed ${dot.color}` },
    square: { borderRadius: 2 },
    diamond: { borderRadius: 2, width: size * 0.82, height: size * 0.82 },
    triangle: { clipPath: 'polygon(50% 0, 100% 100%, 0 100%)', border: 'none', alignItems: 'flex-end', paddingBottom: size * 0.04 },
  }[dot.shape] || { borderRadius: '50%' };
  const turn = dot.shape === 'diamond' ? ' rotate(45deg)' : '';
  return (
    <span
      role={legend ? undefined : 'img'}
      aria-label={legend ? undefined : seatAriaLabel(dot.seat, dot.state)}
      aria-hidden={legend ? 'true' : undefined}
      data-seat-state={dot.state}
      style={{
        position: legend ? 'relative' : 'absolute',
        left: legend ? undefined : `${dot.leftPct}%`,
        top: legend ? undefined : `${dot.topPct}%`,
        transform: legend ? (turn.trim() || undefined) : `translate(-50%, -50%)${turn}`,
        width: size,
        height: size,
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: dot.color,
        border: '1.5px solid #040D18',
        boxShadow: dot.state === 'Alert' && !legend ? '0 0 6px #EF4444' : 'none',
        zIndex: 6,
        pointerEvents: 'none',
        boxSizing: 'border-box',
        ...shapeStyle,
      }}
    >
      {showMark && (
        <span aria-hidden="true" style={{
          fontSize: Math.round(size * 0.6),
          fontWeight: 800,
          lineHeight: 1,
          color: filled ? (isSdBlue(dot.color) ? '#FFFFFF' : '#040D18') : legibleText(dot.color),
          transform: turn ? 'rotate(-45deg)' : undefined,
        }}>
          {dot.mark}
        </span>
      )}
    </span>
  );
}

const btnStyle = {
  minWidth: 44,
  minHeight: 44,
  borderRadius: 8,
  background: '#132A42',
  border: '1px solid #2A4560',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  flexShrink: 0,
};
