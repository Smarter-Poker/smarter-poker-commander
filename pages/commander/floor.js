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
  ZoomIn, ZoomOut, RotateCw, Grid, LayoutGrid, Bell, Check, Undo2, Redo2,
  Layers, Wrench, Monitor, Trash2, X, Printer, ShieldCheck, Search, MapPin,
  Banknote, ClipboardList, DoorOpen, Tv, Wine, Navigation, CheckSquare, UserPlus,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { hasPermission } from '../../src/lib/commander/roleGuard';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { createFloorRefresh } from '../../src/lib/commander/floorRefresh';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import { SatinButton, SatinChip, SatinPanel } from '../../src/components/commander/shared/Satin';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../src/hooks/useClientNow';
import { apiData, asArray } from '../../src/lib/commander/apiShape';
import { getTableHeatmapStyle } from '../../src/components/commander/floor/FloorHeatmapBar';
import { SEAT_STATES, SEAT_STATE_ORDER, seatStateInfo, seatAriaLabel } from '../../src/lib/commander/floorLabels';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import FloorDataStatus from '../../src/components/commander/shared/FloorDataStatus';
import {
  useFloorWriteRecovery,
  FloorWriteRecoveryBanner,
  isNetworkInterruptionError,
} from '../../src/lib/commander/floorReconnectRecovery';
import {
  buildPitSheetSnapshot,
  savePitSheetSnapshot,
  loadPitSheetSnapshot,
  openPrintablePitSheet,
} from '../../src/lib/commander/pitSheetSnapshot';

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
const FloorMapEditPanels = dynamic(
  () => import('../../src/components/commander/floor/FloorMapEditPanels'),
  { ssr: false }
);
const FloorAuditPanel = dynamic(
  () => import('../../src/components/commander/floor/FloorAuditPanel'),
  { ssr: false }
);
const FloorQuickJumpBar = dynamic(
  () => import('../../src/components/commander/floor/FloorQuickJumpBar'),
  { ssr: false }
);
const SeatWaitlistBridgeModal = dynamic(
  () => import('../../src/components/commander/tables/SeatWaitlistBridgeModal'),
  { ssr: false }
);
const FloorTvRemoteDrawer = dynamic(
  () => import('../../src/components/commander/floor/FloorTvRemoteDrawer'),
  { ssr: false }
);

const STATUS_CONFIG = {
  in_use: { color: '#F2F7FF', glow: '0 0 12px rgba(16, 84, 174,0.45)', label: 'Active' },
  available: { color: '#F2F7FF', glow: '0 0 8px rgba(16, 84, 174,0.3)', label: 'Open' },
  reserved: { color: '#F2F7FF', glow: '0 0 8px rgba(16, 84, 174,0.35)', label: 'Reserved' },
  maintenance: { color: '#9FB3C8', glow: '0 0 6px rgba(159,179,200,0.2)', label: 'Maintenance' },
  breaking: { color: '#EF4444', glow: '0 0 8px rgba(239,68,68,0.35)', label: 'Breaking' },
};

const GAME_COLORS = {
  NLH: '#F2F7FF',
  PLO: '#E2EDF8',
  PLO5: '#E2EDF8',
  MIXED: '#F2F7FF',
  TOURNAMENT: '#F2F7FF',
  OMAHA: '#EF4444',
  NLO: '#E2EDF8',
};

const TABLE_WIDTH = 166;
const TABLE_HEIGHT = 112;
const GRID_COLS = 5;
const GRID_SNAP_PX = 20;
export const MIN_FLOOR_ZOOM = 0.1;
export const MAX_FLOOR_ZOOM = 1.5;
export const MAX_UNDO_STEPS = 30;

export function clampPinchZoom(startZoom, startDist, currentDist) {
  if (!Number.isFinite(startDist) || startDist <= 0 || !Number.isFinite(currentDist) || currentDist <= 0) {
    return Math.min(MAX_FLOOR_ZOOM, Math.max(MIN_FLOOR_ZOOM, Number(startZoom) || 1));
  }
  const scaled = (Number(startZoom) || 1) * (currentDist / startDist);
  return Math.min(MAX_FLOOR_ZOOM, Math.max(MIN_FLOOR_ZOOM, Number(scaled.toFixed(2))));
}

export function cloneLayoutSnapshot(positions, rotations) {
  const posCopy = {};
  for (const [id, p] of Object.entries(positions || {})) {
    if (p) posCopy[id] = { x: Number(p.x) || 0, y: Number(p.y) || 0 };
  }
  const rotCopy = {};
  for (const [id, r] of Object.entries(rotations || {})) {
    rotCopy[id] = Number(r) || 0;
  }
  return { positions: posCopy, rotations: rotCopy };
}

function formatMaintenanceBadge(issue) {
  if (!issue || typeof issue !== 'object') return 'Maintenance';
  if (typeof issue.category_label === 'string' && issue.category_label.trim()) return issue.category_label.trim();
  const labels = {
    shuffler_jam: 'Shuffler Jam',
    felt_damage: 'Felt Damage',
    tablet_mount: 'Tablet Mount',
    power_usb: 'Power / USB',
    chip_tray: 'Chip Tray',
    lighting: 'Lighting',
    other: 'Maintenance',
  };
  return labels[issue.category] || 'Maintenance';
}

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
  const [venueName, setVenueName] = useState('');
  const [rawWaitlist, setRawWaitlist] = useState([]);
  const [activeGamesList, setActiveGamesList] = useState([]);
  const lastGood = useLastGoodData();
  const { succeed: markLoaded, fail: keepLastGood } = lastGood;
  const [selectedTableId, setSelectedTableId] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [heatmapMode, setHeatmapMode] = useState('normal');
  const [showDemandAdvisor, setShowDemandAdvisor] = useState(false);
  const [showBalanceAdvisor, setShowBalanceAdvisor] = useState(false);
  const [showAuditPanel, setShowAuditPanel] = useState(false);
  const [showQuickJump, setShowQuickJump] = useState(false);
  const [showTvRemote, setShowTvRemote] = useState(false);
  const [waitlistBridge, setWaitlistBridge] = useState(null); // { table, seatNumber, openSeatNumbers }

  // Room Landmarks, Named Pit Zones & Multi-Select Align/Distribute state
  const [landmarks, setLandmarks] = useState([]);
  const [zones, setZones] = useState([]);
  const [activeZoneId, setActiveZoneId] = useState('all');
  const [showEditToolsPanel, setShowEditToolsPanel] = useState(false);
  const [editToolsTab, setEditToolsTab] = useState('align');
  const [savingAnnotations, setSavingAnnotations] = useState(false);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [multiSelectedIds, setMultiSelectedIds] = useState([]);
  const [draggingLandmarkId, setDraggingLandmarkId] = useState(null);
  const landmarkDragOffsetRef = useRef({ x: 0, y: 0 });
  const landmarksRef = useRef([]);
  landmarksRef.current = landmarks;
  const zonesRef = useRef([]);
  zonesRef.current = zones;

  // Minute-precision hydration-safe clock (avoids 1s full-canvas re-renders)
  const [now] = useClientNow({ intervalMs: 15000 });

  // Drag state
  const [draggingId, setDraggingId] = useState(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [positions, setPositions] = useState({}); // { table_id: { x, y } }
  const [rotations, setRotations] = useState({}); // { table_id: degrees }
  const [hasChanges, setHasChanges] = useState(false);
  const [toast, setToast] = useState(null);

  // Multi-step Undo / Redo (up to 30 layout steps) + pinch/pan gesture tracking
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const dragSnapshotRef = useRef(null);
  const dragPushedUndoRef = useRef(false);
  const pinchRef = useRef(null);

  // Saved Layout Templates state
  const [layoutTemplates, setLayoutTemplates] = useState([]);
  const [showTemplatesPanel, setShowTemplatesPanel] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateDesc, setTemplateDesc] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [deletingTemplateId, setDeletingTemplateId] = useState(null);

  const stageTable = useCallback(id => {
    if (!dirtyTables.current.has(id)) dirtyTables.current.set(id, persistedLayout.current.get(id));
    setHasChanges(true);
  }, []);

  const pushUndoSnapshot = useCallback((snapshot) => {
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), snapshot]);
    setRedoStack([]);
  }, []);

  const syncDirtyFromSnapshot = useCallback((nextPos, nextRot) => {
    const nextDirty = new Map();
    const basePos = savedLayout.current.positions || {};
    const baseRot = savedLayout.current.rotations || {};
    const ids = new Set([...Object.keys(nextPos || {}), ...Object.keys(basePos)]);
    for (const id of ids) {
      const p = nextPos[id];
      const bp = basePos[id];
      const r = Number(nextRot[id]) || 0;
      const br = Number(baseRot[id]) || 0;
      const changed = (p && bp && (Math.round(p.x) !== Math.round(bp.x) || Math.round(p.y) !== Math.round(bp.y)))
        || r !== br;
      if (changed && persistedLayout.current.has(id)) {
        nextDirty.set(id, persistedLayout.current.get(id));
      }
    }
    dirtyTables.current = nextDirty;
    setHasChanges(nextDirty.size > 0);
  }, []);

  const handleUndo = useCallback(() => {
    if (!editMode || saving || undoStack.length === 0) return;
    const target = undoStack[undoStack.length - 1];
    const currentSnap = cloneLayoutSnapshot(positions, rotations);
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), currentSnap]);
    setPositions(target.positions);
    setRotations(target.rotations);
    syncDirtyFromSnapshot(target.positions, target.rotations);
  }, [editMode, saving, undoStack, positions, rotations, syncDirtyFromSnapshot]);

  const handleRedo = useCallback(() => {
    if (!editMode || saving || redoStack.length === 0) return;
    const target = redoStack[redoStack.length - 1];
    const currentSnap = cloneLayoutSnapshot(positions, rotations);
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), currentSnap]);
    setPositions(target.positions);
    setRotations(target.rotations);
    syncDirtyFromSnapshot(target.positions, target.rotations);
  }, [editMode, saving, redoStack, positions, rotations, syncDirtyFromSnapshot]);

  // Keyboard shortcuts for Undo / Redo while in layout edit mode
  useEffect(() => {
    if (!editMode) return undefined;
    const onKeyDown = (e) => {
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = String(e.key || '').toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editMode, handleUndo, handleRedo]);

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
      if (parsed.venue_name) setVenueName(parsed.venue_name);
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
      if (!fcRes?.success) unavailable.push('Floor Calls');
      if (!waitlistRes?.success) unavailable.push('Waitlist');
      if (!rotRes?.success || !dealersRes?.success) unavailable.push('Dealers');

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
      setActiveGamesList(activeGames);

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
      let waitingEntries = [];
      if (waitlistRes?.success) {
        const grouped = {};
        const arr = Array.isArray(waitlistRes.data) ? waitlistRes.data : [];
        waitingEntries = arr.filter((w) => w.status === 'waiting' || w.status === 'called');
        arr.filter((w) => w.status === 'waiting').forEach((w) => {
          const g = (w.game_type || 'Unknown').toUpperCase();
          grouped[g] = (grouped[g] || 0) + 1;
        });
        setWaitlists(grouped);
        setRawWaitlist(waitingEntries);
      }

      // Active dealers map
      let nextDealerMap = {};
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
        nextDealerMap = dMap;
        setDealerMap(dMap);
      }

      // Active floor calls per table
      let nextCallsMap = {};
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
        nextCallsMap = fcMap;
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
      let nextSessionsMap = {};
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
            nextSessionsMap = batchJson.data;
            setSessionsMap(batchJson.data);
          } else unavailable.push('Seat Sessions');
        } catch { unavailable.push('Seat Sessions'); }
      } else {
        setSessionsMap({});
      }
      if (!outdated()) {
        setMissingFeeds(unavailable);
        savePitSheetSnapshot(
          venueId,
          buildPitSheetSnapshot({
            venueId,
            venueName,
            tables: rawTables,
            games: activeGames,
            sessions: nextSessionsMap,
            dealerMap: nextDealerMap,
            floorCalls: nextCallsMap,
            waitlist: waitingEntries,
          })
        );
      }
    } catch (err) {
      if (!outdated() && err?.name !== 'AbortError') {
        console.warn('Floor fetch error:', err);
        if (!keepLastGood()) setLoadError('Failed To Load Floor Map. Tap To Retry.');
      }
    } finally {
      if (!outdated()) setLoading(false);
    }
  }, [venueId, venueName, markLoaded, keepLastGood]);

  const fetchAll = useCallback(() => mapRefresh.current?.refresh(), []);

  const writeRecovery = useFloorWriteRecovery({
    onReconcile: async () => {
      await fetchAll();
      return { confirmed: false, message: 'Floor Map Refreshed - Review Unsaved Layout Changes Or Tap Retry Action' };
    },
  });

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

  useCommanderSync(venueId, fetchAll, { entities: ['tables', 'games', 'floor_calls', 'dealers', 'waitlist'] });

  const fetchLayoutTemplates = useCallback(async (signal) => {
    if (!venueId) return;
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(`/api/commander/floor/presets?kind=floor_layout&venue_id=${venueId}`, opts);
      if (!res.ok) return;
      const json = await res.json().catch(() => null);
      if (signal?.aborted || !json?.success) return;
      const d = apiData(json);
      setLayoutTemplates(asArray(d.floor_layout_templates));
      if (d.floor_map_annotations && typeof d.floor_map_annotations === 'object') {
        setLandmarks(asArray(d.floor_map_annotations.landmarks));
        setZones(asArray(d.floor_map_annotations.zones));
      }
    } catch {
      // Templates are secondary layout tools; keep floor map running.
    }
  }, [venueId]);

  const handleSaveAnnotations = useCallback(async ({ landmarks: nextLandmarks, zones: nextZones }) => {
    if (!venueId || savingAnnotations) return;
    setSavingAnnotations(true);
    try {
      const res = await commanderFetch('/api/commander/floor/presets', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          kind: 'map_annotations',
          landmarks: nextLandmarks,
          zones: nextZones,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        if (isNetworkInterruptionError({ status: res.status })) {
          writeRecovery.recordInterrupted({
            actionLabel: 'Save Floor Map Annotations',
            operationKey: `annotations:${venueId}`,
            meta: { kind: 'annotations', landmarks: nextLandmarks, zones: nextZones },
          });
          return;
        }
        setToast({ type: 'error', text: extractErr(json, 'Could Not Save Floor Map Annotations') });
        return;
      }
      const savedAnn = apiData(json)?.floor_map_annotations || { landmarks: nextLandmarks, zones: nextZones };
      setLandmarks(asArray(savedAnn.landmarks));
      setZones(asArray(savedAnn.zones));
      setToast({ type: 'success', text: 'Saved Floor Map Landmarks And Pit Zones' });
    } catch (err) {
      if (isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Save Floor Map Annotations',
          operationKey: `annotations:${venueId}`,
          meta: { kind: 'annotations', landmarks: nextLandmarks, zones: nextZones },
        });
      } else {
        setToast({ type: 'error', text: 'Could Not Save Floor Map Annotations. Please Try Again.' });
      }
    } finally {
      setSavingAnnotations(false);
    }
  }, [venueId, savingAnnotations, writeRecovery]);

  const handleApplyAlignment = useCallback(async (operation) => {
    if (!editMode || saving || multiSelectedIds.length < 2) return;
    try {
      const { computeMultiSelectAlignment } = await import('../../src/components/commander/floor/FloorMapEditPanels');
      const { nextPositions, changedIds } = computeMultiSelectAlignment(operation, multiSelectedIds, positions, {
        snapToGrid,
        gridPx: GRID_SNAP_PX,
      });
      if (!changedIds.length) {
        setToast({ type: 'success', text: 'Selected Tables Are Already Aligned' });
        return;
      }
      pushUndoSnapshot(cloneLayoutSnapshot(positions, rotations));
      changedIds.forEach((id) => stageTable(id));
      setPositions(nextPositions);
      setToast({ type: 'success', text: `Aligned ${changedIds.length} ${changedIds.length === 1 ? 'Table' : 'Tables'}. Tap Save Layout To Persist.` });
    } catch {
      setToast({ type: 'error', text: 'Could Not Align Selected Tables' });
    }
  }, [editMode, saving, multiSelectedIds, positions, rotations, snapToGrid, pushUndoSnapshot, stageTable]);

  const handlePrintPitSheet = useCallback(() => {
    const snap = !loadError && tables.length > 0
      ? buildPitSheetSnapshot({
          venueId,
          venueName,
          tables,
          games: activeGamesList,
          sessions: sessionsMap,
          dealerMap,
          floorCalls: floorCallsMap,
          waitlist: rawWaitlist,
        })
      : loadPitSheetSnapshot(venueId);
    if (!snap) {
      setToast({ type: 'error', text: 'No Pit Sheet Snapshot Available Yet' });
      return;
    }
    openPrintablePitSheet(snap, {
      venueName,
      offline: Boolean(loadError) || (typeof navigator !== 'undefined' && navigator.onLine === false),
    });
  }, [loadError, tables, venueId, venueName, activeGamesList, sessionsMap, dealerMap, floorCallsMap, rawWaitlist]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchLayoutTemplates(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, fetchLayoutTemplates]);

  const handleSaveTemplate = async (e) => {
    e.preventDefault();
    if (savingTemplate || !venueId || !tables.length) return;
    const cleanName = templateName.trim();
    if (!cleanName) {
      setToast({ type: 'error', text: 'Enter A Template Name Before Saving' });
      return;
    }
    setSavingTemplate(true);
    try {
      const payloadPositions = tables.map((t) => {
        const pos = positions[t.id] || { x: 0, y: 0 };
        return {
          table_id: t.id,
          table_number: t.table_number ?? t.number ?? null,
          position_x: Math.round(pos.x),
          position_y: Math.round(pos.y),
          rotation: Number(rotations[t.id]) || 0,
        };
      });
      const res = await commanderFetch('/api/commander/floor/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          kind: 'floor_layout',
          name: cleanName,
          description: templateDesc.trim(),
          positions: payloadPositions,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setToast({ type: 'error', text: extractErr(json, 'Could Not Save Layout Template') });
        return;
      }
      setLayoutTemplates(asArray(apiData(json).floor_layout_templates));
      setTemplateName('');
      setTemplateDesc('');
      setToast({ type: 'success', text: `Saved Layout Template "${cleanName}"` });
    } catch {
      setToast({ type: 'error', text: 'Could Not Save Layout Template. Please Try Again.' });
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleApplyTemplate = (tpl) => {
    if (!tpl || !Array.isArray(tpl.positions) || !tables.length) return;
    pushUndoSnapshot(cloneLayoutSnapshot(positions, rotations));
    const byId = new Map(tpl.positions.filter((p) => p.table_id).map((p) => [String(p.table_id), p]));
    const byNum = new Map(tpl.positions.filter((p) => p.table_number != null).map((p) => [String(p.table_number), p]));
    const nextPos = { ...positions };
    const nextRot = { ...rotations };
    let applied = 0;
    for (const t of tables) {
      const tNum = t.table_number ?? t.number;
      const match = byId.get(String(t.id)) || (tNum != null ? byNum.get(String(tNum)) : null);
      if (!match) continue;
      nextPos[t.id] = { x: Number(match.position_x) || 0, y: Number(match.position_y) || 0 };
      nextRot[t.id] = Number(match.rotation) || 0;
      stageTable(t.id);
      applied += 1;
    }
    if (applied === 0) {
      setToast({ type: 'error', text: 'Template Did Not Match Any Tables In This Room' });
      return;
    }
    setPositions(nextPos);
    setRotations(nextRot);
    setShowTemplatesPanel(false);
    setToast({ type: 'success', text: `Applied "${tpl.name}" As Draft (${applied} ${applied === 1 ? 'Table' : 'Tables'}). Tap Save Layout To Persist.` });
  };

  const handleDeleteTemplate = async (tplId, name) => {
    if (!tplId || deletingTemplateId) return;
    setDeletingTemplateId(tplId);
    try {
      const res = await commanderFetch(`/api/commander/floor/presets?kind=floor_layout&id=${encodeURIComponent(tplId)}&venue_id=${venueId}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setToast({ type: 'error', text: extractErr(json, 'Could Not Delete Layout Template') });
        return;
      }
      setLayoutTemplates(asArray(apiData(json).floor_layout_templates));
      setToast({ type: 'success', text: `Deleted Layout Template "${name}"` });
    } catch {
      setToast({ type: 'error', text: 'Could Not Delete Layout Template. Please Try Again.' });
    } finally {
      setDeletingTemplateId(null);
    }
  };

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
      setUndoStack([]);
      setRedoStack([]);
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
      if (isNetworkInterruptionError(err)) {
        writeRecovery.recordInterrupted({
          actionLabel: 'Save Floor Layout',
          operationKey: `layout:${venueId}:${updates.length}`,
          meta: { kind: 'layout' },
        });
      } else {
        setToast({ type: 'error', text: 'Action Failed: Save Layout. Please Try Again.' });
      }
    } finally {
      if (reader === mapRefresh.current) setSaving(false);
    }
  };

  // Auto-Arrange Grid helper in Edit Mode
  const handleAutoArrange = () => {
    pushUndoSnapshot(cloneLayoutSnapshot(positions, rotations));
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
    if (e.touches && e.touches.length >= 2) return;
    if (multiSelectMode || e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      setMultiSelectedIds((prev) => (prev.includes(tableId) ? prev.filter((id) => id !== tableId) : [...prev, tableId]));
      return;
    }
    e.preventDefault();
    const pos = positions[tableId] || { x: 0, y: 0 };
    const { clientX, clientY } = getEventPos(e);
    const canvasRect = canvasRef.current?.getBoundingClientRect();
    const scrollTop = canvasRef.current?.scrollTop || 0;
    const scrollLeft = canvasRef.current?.scrollLeft || 0;
    dragSnapshotRef.current = cloneLayoutSnapshot(positions, rotations);
    dragPushedUndoRef.current = false;
    setDraggingId(tableId);
    setDragOffset({
      x: clientX - (canvasRect?.left || 0) + scrollLeft - pos.x * zoom,
      y: clientY - (canvasRect?.top || 0) + scrollTop - pos.y * zoom,
    });
  };

  const handleDragMove = useCallback((e) => {
    if (!draggingId || !canvasRef.current) return;
    if (e.touches && e.touches.length >= 2) {
      setDraggingId(null);
      return;
    }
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
    if (!dragPushedUndoRef.current && dragSnapshotRef.current) {
      dragPushedUndoRef.current = true;
      pushUndoSnapshot(dragSnapshotRef.current);
    }
    stageTable(draggingId);
    setPositions((prev) => ({
      ...prev,
      [draggingId]: { x: newX, y: newY },
    }));
  }, [draggingId, dragOffset, zoom, snapToGrid, saving, stageTable, pushUndoSnapshot]);

  const handleDragEnd = useCallback(() => {
    setDraggingId(null);
    dragSnapshotRef.current = null;
    dragPushedUndoRef.current = false;
  }, []);

  // Native two-finger Pinch-to-Zoom & Two-Finger Pan on tablets/touchscreens
  const handleCanvasTouchStart = useCallback((e) => {
    if (!e.touches || e.touches.length !== 2 || !canvasRef.current) return;
    setDraggingId(null);
    const t1 = e.touches[0];
    const t2 = e.touches[1];
    const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
    pinchRef.current = {
      startDist: dist || 1,
      startZoom: zoom,
      startMidX: (t1.clientX + t2.clientX) / 2,
      startMidY: (t1.clientY + t2.clientY) / 2,
      startScrollLeft: canvasRef.current.scrollLeft || 0,
      startScrollTop: canvasRef.current.scrollTop || 0,
    };
  }, [zoom]);

  const handleCanvasTouchMove = useCallback((e) => {
    const pinch = pinchRef.current;
    if (!pinch || !e.touches || e.touches.length !== 2 || !canvasRef.current) return;
    e.preventDefault();
    const t1 = e.touches[0];
    const t2 = e.touches[1];
    const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
    const nextZoom = clampPinchZoom(pinch.startZoom, pinch.startDist, dist);
    setZoom(nextZoom);
    const midX = (t1.clientX + t2.clientX) / 2;
    const midY = (t1.clientY + t2.clientY) / 2;
    canvasRef.current.scrollLeft = Math.max(0, pinch.startScrollLeft - (midX - pinch.startMidX));
    canvasRef.current.scrollTop = Math.max(0, pinch.startScrollTop - (midY - pinch.startMidY));
  }, []);

  const handleCanvasTouchEnd = useCallback((e) => {
    if (!e.touches || e.touches.length < 2) {
      pinchRef.current = null;
    }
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

  useEffect(() => {
    if (!draggingLandmarkId) return undefined;
    const onMove = (e) => {
      if (!canvasRef.current) return;
      e.preventDefault();
      const { clientX, clientY } = getEventPos(e);
      const canvasRect = canvasRef.current.getBoundingClientRect();
      const scrollTop = canvasRef.current.scrollTop || 0;
      const scrollLeft = canvasRef.current.scrollLeft || 0;
      let nextX = Math.max(0, (clientX - canvasRect.left + scrollLeft - landmarkDragOffsetRef.current.x) / zoom);
      let nextY = Math.max(0, (clientY - canvasRect.top + scrollTop - landmarkDragOffsetRef.current.y) / zoom);
      if (snapToGrid) {
        nextX = Math.round(nextX / GRID_SNAP_PX) * GRID_SNAP_PX;
        nextY = Math.round(nextY / GRID_SNAP_PX) * GRID_SNAP_PX;
      }
      setLandmarks((prev) => prev.map((lm) => (lm.id === draggingLandmarkId ? { ...lm, x: Math.round(nextX), y: Math.round(nextY) } : lm)));
    };
    const onEnd = () => {
      setDraggingLandmarkId(null);
      handleSaveAnnotations({ landmarks: landmarksRef.current, zones: zonesRef.current });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);
    window.addEventListener('touchcancel', onEnd);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onEnd);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onEnd);
    };
  }, [draggingLandmarkId, zoom, snapToGrid, handleSaveAnnotations]);

  // Zone-filtered tables
  const visibleTables = (() => {
    if (!activeZoneId || activeZoneId === 'all' || zones.length === 0) return tables;
    if (activeZoneId === 'unassigned') {
      const assigned = new Set();
      zones.forEach((z) => asArray(z.table_numbers).forEach((n) => assigned.add(Number(n))));
      return tables.filter((t) => !assigned.has(Number(t.table_number ?? t.number)));
    }
    const z = zones.find((item) => String(item.id) === String(activeZoneId));
    if (!z) return tables;
    const allowed = new Set(asArray(z.table_numbers).map(Number));
    return tables.filter((t) => allowed.has(Number(t.table_number ?? t.number)));
  })();

  // Computed stats
  const activeTables = visibleTables.filter((t) => t.status === 'in_use');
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

  // Resolve incoming tableId or table number query links against the room's current tables.
  useEffect(() => {
    const id = router.query.tableId;
    const numParam = router.query.table;
    const linkKey = typeof id === 'string' ? `id:${id}` : (typeof numParam === 'string' && numParam.trim() ? `num:${numParam.trim()}` : null);
    if (!linkKey) { handledTableLink.current = null; return; }
    if (loading || loadError || !router.isReady) return;
    if (handledTableLink.current === linkKey) return;
    handledTableLink.current = linkKey;
    const match = typeof id === 'string'
      ? tables.find(table => String(table.id) === id)
      : tables.find(table => String(table.table_number ?? table.number ?? '') === String(numParam).trim());
    if (match) setSelectedTableId(match.id);
    else setToast({ type: 'error', text: 'Table Unavailable In This Room.' });
  }, [router.query.tableId, router.query.table, router.isReady, tables, loading, loadError]);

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
    const seatsUnconfirmed = knownOccupied.size < (table.current_players || 0) || missingFeeds.some((f) => String(f).toLowerCase() === 'seat sessions');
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
        color: info.color,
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
            <SatinButton disabled={!tables.length} onClick={fitRoom} style={{ ...btnStyle, width: 'auto', padding: '0 10px' }}>
              Fit Room
            </SatinButton>
            {/* Zoom controls (44px touch targets) */}
            <SatinButton onClick={() => setZoom((z) => Math.min(z, Math.max(0.1, +(z - 0.1).toFixed(1))))} aria-label="Zoom Out" style={btnStyle}>
              <ZoomOut size={16} color="#BDD0E2" />
            </SatinButton>
            <SatinButton
              onClick={() => setZoom(1)}
              aria-label="Reset Zoom To 100 Percent"
              style={{ ...btnStyle, width: 'auto', padding: '0 10px', fontSize: 12, fontWeight: 700, color: '#BDD0E2' }}
            >
              {Math.round(zoom * 100)}%
            </SatinButton>
            <SatinButton onClick={() => setZoom((z) => Math.min(1.5, +(z + 0.1).toFixed(1)))} aria-label="Zoom In" style={btnStyle}>
              <ZoomIn size={16} color="#BDD0E2" />
            </SatinButton>

            <div style={{ width: 1, height: 24, background: '#2A4560', margin: '0 2px' }} />

            {/* Snap-To-Grid, Auto-Arrange, Undo/Redo & Templates (Edit Mode) */}
            {editMode && (
              <>
                <SatinButton
                  pressed={snapToGrid}
                  onClick={() => setSnapToGrid((v) => !v)}
                  aria-label="Toggle Snap-To-Grid"
                  style={{
                    ...btnStyle,
                    width: 'auto',
                    padding: '0 10px',
                    gap: 5,
                    color: snapToGrid ? '#FFFFFF' : '#BDD0E2',
                    fontSize: 12,
                    fontWeight: 700,
                  }}
                >
                  <Grid size={14} /> Snap-To-Grid
                </SatinButton>
                <SatinButton
                  disabled={saving}
                  onClick={handleAutoArrange}
                  aria-label="Auto-Arrange Grid"
                  style={{ ...btnStyle, width: 'auto', padding: '0 10px', gap: 5, color: '#BDD0E2', fontSize: 12, fontWeight: 700 }}
                >
                  <LayoutGrid size={14} /> Auto-Arrange
                </SatinButton>
                <SatinButton
                  disabled={saving || undoStack.length === 0}
                  onClick={handleUndo}
                  aria-label="Undo Layout Change"
                  style={{ ...btnStyle, width: 'auto', padding: '0 10px', gap: 5, color: '#BDD0E2', fontSize: 12, fontWeight: 700 }}
                >
                  <Undo2 size={14} aria-hidden="true" /> Undo
                </SatinButton>
                <SatinButton
                  disabled={saving || redoStack.length === 0}
                  onClick={handleRedo}
                  aria-label="Redo Layout Change"
                  style={{ ...btnStyle, width: 'auto', padding: '0 10px', gap: 5, color: '#BDD0E2', fontSize: 12, fontWeight: 700 }}
                >
                  <Redo2 size={14} aria-hidden="true" /> Redo
                </SatinButton>
                <SatinButton
                  pressed={showTemplatesPanel}
                  disabled={saving}
                  onClick={() => setShowTemplatesPanel((v) => !v)}
                  aria-expanded={showTemplatesPanel}
                  aria-label="Layout Templates"
                  style={{ ...btnStyle, width: 'auto', padding: '0 10px', gap: 5, color: '#FFFFFF', fontSize: 12, fontWeight: 700 }}
                >
                  <Layers size={14} aria-hidden="true" /> Templates
                </SatinButton>
                <SatinButton
                  pressed={showEditToolsPanel}
                  disabled={saving}
                  onClick={() => setShowEditToolsPanel((v) => !v)}
                  aria-expanded={showEditToolsPanel}
                  aria-label="Zones, Landmarks, And Align Tools"
                  style={{ ...btnStyle, width: 'auto', padding: '0 10px', gap: 5, color: showEditToolsPanel ? '#FFFFFF' : '#F2F7FF', fontSize: 12, fontWeight: 700 }}
                >
                  <MapPin size={14} aria-hidden="true" /> Zones &amp; Align
                </SatinButton>
              </>
            )}

            {/* Edit/View toggle */}
            {canEdit && <SatinButton
              pressed={editMode}
              disabled={loading || Boolean(loadError) || saving || (editMode && hasChanges)}
              onClick={() => {
                const next = !editMode;
                setEditMode(next);
                setSelectedTableId(null);
                setShowTemplatesPanel(false);
                setShowEditToolsPanel(next);
                if (!next) {
                  setMultiSelectMode(false);
                  setMultiSelectedIds([]);
                }
              }}
              title={editMode ? 'Lock Layout' : 'Unlock To Edit'}
              aria-label={editMode ? 'Lock Layout' : 'Unlock To Edit'}
              style={{ ...btnStyle, width: 'auto', padding: '0 12px', gap: 6 }}
            >
              {editMode ? <Unlock size={18} color="#F2F7FF" /> : <Lock size={18} color="#9FB3C8" />}
              {editMode ? 'Lock Layout' : 'Edit Layout'}
            </SatinButton>}

            {editMode && hasChanges && (
              <SatinButton disabled={saving} style={{ ...btnStyle, width: 'auto', padding: '0 12px' }}
                onClick={() => {
                  dirtyTables.current.clear();
                  setUndoStack([]);
                  setRedoStack([]);
                  setPositions(savedLayout.current.positions);
                  setRotations(savedLayout.current.rotations);
                  setHasChanges(false);
                  setEditMode(false);
                  setShowTemplatesPanel(false);
                  fetchAll();
                }}>
                Discard Edits
              </SatinButton>
            )}
            {/* Save button */}
            {editMode && hasChanges && (
              <SatinButton
                variant="primary"
                onClick={savePositions}
                disabled={saving || Boolean(loadError)}
                style={{ ...btnStyle, width: 'auto', padding: '0 14px', gap: 5 }}
              >
                {saving ? <Loader2 size={14} color="#fff" style={{ animation: 'spin 1s linear infinite' }} /> : <Save size={14} color="#fff" />}
                <span style={{ fontSize: 12, fontWeight: 700, color: '#fff' }}>{saving ? 'Saving...' : 'Save Layout'}</span>
              </SatinButton>
            )}
            {saved && (
              <span style={{ fontSize: 12, color: '#F2F7FF', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Check size={14} /> Saved
              </span>
            )}

            <SatinButton
              pressed={showBalanceAdvisor}
              onClick={() => setShowBalanceAdvisor((v) => !v)}
              aria-expanded={showBalanceAdvisor}
              aria-label="Toggle Table Balance Advisor"
              style={{
                ...btnStyle,
                width: 'auto',
                padding: '0 10px',
                gap: 5,
                color: showBalanceAdvisor ? '#FFFFFF' : '#F2F7FF',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              Balance
            </SatinButton>

            <SatinButton
              pressed={showDemandAdvisor}
              onClick={() => setShowDemandAdvisor((v) => !v)}
              aria-expanded={showDemandAdvisor}
              aria-label="Toggle Demand Advisor"
              style={{
                ...btnStyle,
                width: 'auto',
                padding: '0 10px',
                gap: 5,
                color: showDemandAdvisor ? '#FFFFFF' : '#F2F7FF',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <Activity size={14} aria-hidden="true" /> Demand Advisor
            </SatinButton>

            <SatinButton
              onClick={() => router.push('/commander/must-move?tab=changes').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e))}
              aria-label="Open Table-Change Queue"
              style={{
                ...btnStyle,
                width: 'auto',
                padding: '0 10px',
                gap: 5,
                color: '#F2F7FF',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              Table-Change Queue
            </SatinButton>

            <SatinButton
              onClick={() => router.push('/commander/displays/floor-wallboard?preview=1').catch((e) => console.warn('[App] Handled promise rejection:', e?.message || e))}
              aria-label="Open Pit Boss Wallboard"
              style={{
                ...btnStyle,
                width: 'auto',
                padding: '0 10px',
                gap: 5,
                color: '#F2F7FF',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <Monitor size={14} aria-hidden="true" /> Pit Boss Wallboard
            </SatinButton>

            <SatinButton
              onClick={() => setShowTvRemote(true)}
              aria-label="Open TV Remote Control"
              data-testid="floor-tv-remote-btn"
              style={{
                ...btnStyle,
                width: 'auto',
                padding: '0 10px',
                gap: 5,
                color: '#F2F7FF',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <Tv size={14} aria-hidden="true" /> TV Remote
            </SatinButton>

            <SatinButton
              onClick={() => setShowAuditPanel(true)}
              aria-label="Open Floor Audit Log"
              style={{
                ...btnStyle,
                width: 'auto',
                padding: '0 10px',
                gap: 5,
                color: '#F2F7FF',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <ShieldCheck size={14} aria-hidden="true" /> Floor Audit Log
            </SatinButton>

            <SatinButton
              onClick={handlePrintPitSheet}
              aria-label="Print Pit Sheet"
              style={{
                ...btnStyle,
                width: 'auto',
                padding: '0 10px',
                gap: 5,
                color: '#F2F7FF',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <Printer size={14} aria-hidden="true" /> Print Pit Sheet
            </SatinButton>

            <SatinButton
              onClick={() => setShowQuickJump(true)}
              aria-label="Quick Jump Bar"
              style={{
                ...btnStyle,
                width: 'auto',
                padding: '0 10px',
                gap: 5,
                color: '#F2F7FF',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <Search size={14} aria-hidden="true" /> Quick Jump
            </SatinButton>

            <SatinButton onClick={() => fetchAll()} style={btnStyle} aria-label="Refresh Floor Map">
              <RefreshCw size={15} color="#BDD0E2" />
            </SatinButton>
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

        {/* Saved Layout Templates Picker & Save Current Layout Panel */}
        {editMode && showTemplatesPanel && (
          <div style={{ padding: '12px 16px', background: '#040D18', borderBottom: '1px solid #2A4560', flexShrink: 0 }}>
            <SatinPanel depth="raised" aria-label="Saved Layout Templates" className="rounded-2xl border border-[#445E77] p-4 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers size={16} color="#F2F7FF" aria-hidden="true" />
                  <h2 className="text-sm font-bold text-white">Saved Layout Templates ({layoutTemplates.length}/12)</h2>
                </div>
                <SatinButton
                  variant="ghost"
                  onClick={() => setShowTemplatesPanel(false)}
                  aria-label="Close Templates Panel"
                  style={{ minWidth: 44, minHeight: 44, padding: 0 }}
                >
                  <X size={16} color="#BDD0E2" aria-hidden="true" />
                </SatinButton>
              </div>

              {layoutTemplates.length === 0 ? (
                <p className="text-xs text-[#9FB3C8]">No Saved Layout Templates Yet. Save Your Current Floor Arrangement Below.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {layoutTemplates.map((tpl) => (
                    <SatinPanel key={tpl.id} depth="row" className="rounded-xl border border-[#2A4560] p-3 flex flex-col gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-white truncate">{tpl.name}</p>
                        {tpl.description && <p className="text-xs text-[#9FB3C8] truncate">{tpl.description}</p>}
                        <p className="text-xs text-[#F2F7FF] mt-0.5">{asArray(tpl.positions).length} Table Positions</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <SatinButton
                          variant="primary"
                          onClick={() => handleApplyTemplate(tpl)}
                          style={{ flex: 1, minHeight: 44, padding: '0 10px', fontSize: 12, fontWeight: 700 }}
                        >
                          Apply As Draft
                        </SatinButton>
                        <SatinButton
                          variant="ghost"
                          disabled={deletingTemplateId === tpl.id}
                          onClick={() => handleDeleteTemplate(tpl.id, tpl.name)}
                          aria-label={`Delete Template ${tpl.name}`}
                          style={{ minWidth: 44, minHeight: 44, padding: 0 }}
                        >
                          <Trash2 size={15} color="#EF4444" aria-hidden="true" />
                        </SatinButton>
                      </div>
                    </SatinPanel>
                  ))}
                </div>
              )}

              <form onSubmit={handleSaveTemplate} className="border-t border-[#2A4560] pt-3 flex flex-wrap items-end gap-2.5">
                <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] flex-1 min-w-[180px] gap-1">
                  Save Current Layout As Template
                  <input
                    type="text"
                    maxLength={80}
                    required
                    value={templateName}
                    onChange={(e) => setTemplateName(e.target.value)}
                    placeholder="Weekend Cash Peak Layout"
                    className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                  />
                </label>
                <label className="flex flex-col text-xs font-semibold text-[#BDD0E2] flex-1 min-w-[180px] gap-1">
                  Description (Optional)
                  <input
                    type="text"
                    maxLength={240}
                    value={templateDesc}
                    onChange={(e) => setTemplateDesc(e.target.value)}
                    placeholder="12 Cash Tables Plus Feature Pit"
                    className="min-h-11 rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-sm text-white"
                  />
                </label>
                <SatinButton
                  type="submit"
                  variant="primary"
                  disabled={savingTemplate || !tables.length}
                  style={{ minHeight: 44, padding: '0 16px', gap: 6, fontSize: 12, fontWeight: 700 }}
                >
                  <Save size={14} aria-hidden="true" />
                  {savingTemplate ? 'Saving...' : 'Save Current Layout As Template'}
                </SatinButton>
              </form>
            </SatinPanel>
          </div>
        )}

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

        {/* Zone Filter Pills Bar (shared across floor views) */}
        {!loadError && zones.length > 0 && (
          <div
            role="group"
            aria-label="Filter Floor Map By Pit Zone"
            style={{
              padding: '8px 16px',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 6,
              alignItems: 'center',
              background: '#0A1829',
              borderBottom: '1px solid #2A4560',
              flexShrink: 0,
            }}
          >
            <span style={{ fontSize: 11, fontWeight: 700, color: '#F2F7FF', marginRight: 4, textTransform: 'uppercase' }}>
              Pit Zones:
            </span>
            <SatinChip
              selected={activeZoneId === 'all'}
              onClick={() => setActiveZoneId('all')}
              style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
            >
              All Zones ({tables.length})
            </SatinChip>
            {zones.map((z) => (
              <SatinChip
                key={z.id}
                selected={activeZoneId === z.id}
                onClick={() => setActiveZoneId(z.id)}
                style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
              >
                {z.name} ({asArray(z.table_numbers).length})
              </SatinChip>
            ))}
            <SatinChip
              selected={activeZoneId === 'unassigned'}
              onClick={() => setActiveZoneId('unassigned')}
              style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
            >
              Unassigned
            </SatinChip>
          </div>
        )}

        {/* Lazy-Loaded Multi-Select Align, Landmarks & Pit Zones Panels */}
        {editMode && showEditToolsPanel && (
          <FloorMapEditPanels
            tables={tables}
            landmarks={landmarks}
            zones={zones}
            multiSelectMode={multiSelectMode}
            selectedTableIds={multiSelectedIds}
            onToggleMultiSelect={() => setMultiSelectMode((v) => !v)}
            onClearMultiSelect={() => setMultiSelectedIds([])}
            onSelectAllTables={() => setMultiSelectedIds(visibleTables.map((t) => t.id))}
            onApplyAlignment={handleApplyAlignment}
            onSaveAnnotations={handleSaveAnnotations}
            savingAnnotations={savingAnnotations}
            activeTab={editToolsTab}
            onTabChange={setEditToolsTab}
            onClose={() => setShowEditToolsPanel(false)}
          />
        )}

        {/* Open-Seat Waitlist Bridge Bar for Selected Live Table */}
        {selectedTable && !loadError && !editMode && selectedTable.status === 'in_use' && (() => {
          const openDots = getSeatDots(selectedTable).filter((d) => d.state === 'Open');
          if (openDots.length === 0) return null;
          const openNums = openDots.map((d) => d.seat);
          const tNum = selectedTable.table_number ?? selectedTable.number;
          return (
            <div
              role="region"
              aria-label={`Open Seats At Table ${tNum}`}
              style={{
                padding: '8px 16px',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
                background: '#0D192E',
                borderBottom: '1px solid #1054AE',
                flexShrink: 0,
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', display: 'flex', alignItems: 'center', gap: 6 }}>
                <UserPlus size={14} aria-hidden="true" />
                Table {tNum} Open Seats - Tap To Call Or Seat From Waitlist:
              </span>
              {openNums.map((sNum) => (
                <SatinButton
                  key={sNum}
                  variant="primary"
                  onClick={() => setWaitlistBridge({ table: selectedTable, seatNumber: sNum, openSeatNumbers: openNums })}
                  style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
                >
                  Fill Seat {sNum}
                </SatinButton>
              ))}
            </div>
          );
        })()}

        {/* Write Recovery Banner */}
        {writeRecovery.state && (
          <div style={{ padding: '8px 16px 0' }}>
            <FloorWriteRecoveryBanner
              state={writeRecovery.state}
              onRetry={(st) => {
                writeRecovery.clear();
                if (st?.meta?.kind === 'annotations') {
                  handleSaveAnnotations({ landmarks: st.meta.landmarks, zones: st.meta.zones });
                } else if (st?.meta?.kind === 'layout') {
                  savePositions();
                } else {
                  fetchAll();
                }
              }}
              onDismiss={writeRecovery.dismiss}
            />
          </div>
        )}

        <FloorDataStatus lastGood={lastGood} onRetry={() => fetchAll()} />
        {/* Error banner (keeps Print Pit Sheet accessible even offline!) */}
        {loadError && (
          <div style={{
            padding: '10px 16px', background: 'rgba(239,68,68,0.15)', borderBottom: '1px solid #EF444450',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12,
          }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#EF4444' }}>{loadError}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <SatinButton
                variant="secondary"
                onClick={handlePrintPitSheet}
                style={{ minHeight: 44, padding: '0 14px', fontWeight: 700, fontSize: 12, gap: 6, color: '#F2F7FF' }}
              >
                <Printer size={14} aria-hidden="true" /> Print Pit Sheet
              </SatinButton>
              <SatinButton
                variant="danger"
                onClick={() => fetchAll()}
                style={{ minHeight: 44, padding: '0 14px', fontWeight: 700, fontSize: 12 }}
              >
                Retry
              </SatinButton>
            </div>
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
            onTouchStart={handleCanvasTouchStart}
            onTouchMove={handleCanvasTouchMove}
            onTouchEnd={handleCanvasTouchEnd}
            onTouchCancel={handleCanvasTouchEnd}
            style={{
              flex: 'none', height: 'clamp(280px, 62vh, 850px)', width: '100%', minWidth: 0, overflow: 'auto', position: 'relative',
              overscrollBehaviorX: 'contain',
              background: `
                radial-gradient(circle at 50% 50%, rgba(16, 84, 174,0.06) 0%, transparent 70%),
                linear-gradient(rgba(16, 84, 174, 0.04) 1px, transparent 1px),
                linear-gradient(90deg, rgba(16, 84, 174, 0.04) 1px, transparent 1px),
                #040D18
              `,
              backgroundSize: `100% 100%, ${GRID_SNAP_PX * zoom}px ${GRID_SNAP_PX * zoom}px, ${GRID_SNAP_PX * zoom}px ${GRID_SNAP_PX * zoom}px`,
              cursor: editMode ? 'crosshair' : 'default',
            }}
          >
            <div style={{ width: canvasWidth * zoom, height: canvasHeight * zoom, position: 'relative', transformOrigin: '0 0' }}>
              {/* Room Landmarks rendered on canvas */}
              {landmarks.map((lm) => (
                <div
                  key={lm.id}
                  data-floor-landmark={lm.kind}
                  onMouseDown={(e) => {
                    if (!editMode || savingAnnotations) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const { clientX, clientY } = getEventPos(e);
                    const canvasRect = canvasRef.current?.getBoundingClientRect();
                    const scrollTop = canvasRef.current?.scrollTop || 0;
                    const scrollLeft = canvasRef.current?.scrollLeft || 0;
                    landmarkDragOffsetRef.current = {
                      x: clientX - (canvasRect?.left || 0) + scrollLeft - (Number(lm.x) || 0) * zoom,
                      y: clientY - (canvasRect?.top || 0) + scrollTop - (Number(lm.y) || 0) * zoom,
                    };
                    setDraggingLandmarkId(lm.id);
                  }}
                  onTouchStart={(e) => {
                    if (!editMode || savingAnnotations || (e.touches && e.touches.length >= 2)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const { clientX, clientY } = getEventPos(e);
                    const canvasRect = canvasRef.current?.getBoundingClientRect();
                    const scrollTop = canvasRef.current?.scrollTop || 0;
                    const scrollLeft = canvasRef.current?.scrollLeft || 0;
                    landmarkDragOffsetRef.current = {
                      x: clientX - (canvasRect?.left || 0) + scrollLeft - (Number(lm.x) || 0) * zoom,
                      y: clientY - (canvasRect?.top || 0) + scrollTop - (Number(lm.y) || 0) * zoom,
                    };
                    setDraggingLandmarkId(lm.id);
                  }}
                  style={{
                    position: 'absolute',
                    left: (Number(lm.x) || 0) * zoom,
                    top: (Number(lm.y) || 0) * zoom,
                    padding: `${Math.max(4, 6 * zoom)}px ${Math.max(8, 12 * zoom)}px`,
                    borderRadius: 10,
                    background: 'rgba(13, 25, 46, 0.94)',
                    border: `1.5px solid ${draggingLandmarkId === lm.id ? '#1054AE' : '#1054AE'}`,
                    color: '#F2F7FF',
                    fontSize: Math.max(10, 12 * zoom),
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    zIndex: draggingLandmarkId === lm.id ? 90 : 4,
                    cursor: editMode ? 'grab' : 'default',
                    userSelect: 'none',
                    boxShadow: '0 4px 12px rgba(0,0,0,0.45)',
                  }}
                >
                  <LandmarkIcon kind={lm.kind} size={Math.max(12, 14 * zoom)} />
                  <span>{lm.label}</span>
                </div>
              ))}

              {visibleTables.map((table) => {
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
                const isMultiSelected = editMode && multiSelectedIds.includes(table.id);
                const dealerName = dealerMap[tNum] || '';
                const activeCalls = floorCallsMap[tNum] || [];
                const hasCall = activeCalls.length > 0;
                const openMaintenanceIssue = table.features?.maintenance_issue && !table.features.maintenance_issue.resolved_at
                  ? table.features.maintenance_issue
                  : null;
                const hasMaintenanceBadge = status === 'maintenance' || Boolean(openMaintenanceIssue);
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
                const ovalBorderColor = isMultiSelected
                  ? '#1054AE'
                  : heatmapStyle.active && heatmapStyle.borderColor
                    ? heatmapStyle.borderColor
                    : (hasCall ? '#EF4444' : isSelected ? '#1054AE' : cfg.color);
                const ovalBorderSuffix = (isMultiSelected || heatmapStyle.active || isActive || hasCall || isSelected) ? '' : '88';
                const statusGlow = isMultiSelected
                  ? '0 0 18px rgba(16,84,174,0.65)'
                  : heatmapStyle.active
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
                      data-dark-surface=""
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
                          border: '1px solid rgba(16, 84, 174, 0.3)',
                          pointerEvents: 'none',
                        }} />
                      )}

                      {/* Table number */}
                      <div style={{ fontSize: Math.max(11, 16 * zoom), fontWeight: 800, color: '#F2F7FF', lineHeight: 1.05, textShadow: '0 1px 3px rgba(0,0,0,0.5)' }}>
                        T{tNum}
                      </div>

                      {/* Game type + stakes (active) or status (idle) */}
                      {isActive && gameType ? (
                        <div style={{ fontSize: Math.max(8, 10 * zoom), fontWeight: 700, color: gameColor, marginTop: 2 * zoom }}>
                          {gameType} {table.stakes || ''}
                        </div>
                      ) : (
                        <div style={{ fontSize: Math.max(7, 9 * zoom), fontWeight: 600, color: cfg.color, marginTop: 2 * zoom }}>
                          {cfg.label}
                        </div>
                      )}

                      {/* Seat count */}
                      <div style={{ fontSize: Math.max(8, 10 * zoom), color: isActive ? '#F2F7FF' : '#9FB3C8', fontWeight: 700, marginTop: 2 * zoom, display: 'flex', alignItems: 'center', gap: 3 * zoom }}>
                        <Users size={Math.max(8, 10 * zoom)} /> {occupied}/{maxSeats}
                      </div>

                      {/* Tournament badge */}
                      {(table.mode || table.table_purpose) === 'tournament' && (
                        <div style={{
                          position: 'absolute', top: 6 * zoom, right: 14 * zoom,
                          fontSize: Math.max(7, 8 * zoom), fontWeight: 800,
                          color: '#F2F7FF', background: 'rgba(16, 84, 174,0.18)',
                          padding: `${1 * zoom}px ${4 * zoom}px`, borderRadius: 4 * zoom,
                          border: '1px solid rgba(16, 84, 174,0.45)',
                          lineHeight: 1.1,
                        }}>T</div>
                      )}
                    </div>

                    {/* Active Dealer Badge */}
                    {dealerName && (
                      <div style={{
                        position: 'absolute', bottom: -10 * zoom, left: '50%',
                        transform: 'translateX(-50%)',
                        background: '#0A1829', border: '1px solid #1054AE',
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

                    {/* Maintenance Issue Badge */}
                    {hasMaintenanceBadge && !hasCall && (
                      <div
                        data-maintenance-badge=""
                        style={{
                          position: 'absolute', top: -12 * zoom, left: '50%',
                          transform: 'translateX(-50%)',
                          background: '#0A1829', border: '1.5px solid #EF4444',
                          borderRadius: 999, padding: `${2 * zoom}px ${8 * zoom}px`,
                          fontSize: Math.max(8, 9 * zoom), fontWeight: 800, color: '#EF4444',
                          whiteSpace: 'nowrap', zIndex: 12,
                          display: 'flex', alignItems: 'center', gap: 3,
                          boxShadow: '0 2px 8px rgba(239,68,68,0.45)',
                          pointerEvents: 'none',
                        }}
                      >
                        <Wrench size={Math.max(8, 9 * zoom)} aria-hidden="true" /> {formatMaintenanceBadge(openMaintenanceIssue)}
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
                          color: heatmapStyle.badgeTextColor || '#F2F7FF',
                          whiteSpace: 'nowrap',
                          zIndex: 11,
                          boxShadow: '0 2px 8px rgba(0,0,0,0.55)',
                          pointerEvents: 'none',
                        }}
                      >
                        {heatmapStyle.badgeText}
                      </div>
                    )}

                    {/* Edit mode: multi-select badge, drag handle + rotate button */}
                    {editMode && isMultiSelected && (
                      <div style={{
                        position: 'absolute', top: -8, left: -8,
                        width: 22, height: 22, borderRadius: 11,
                        background: '#1054AE', color: '#FFFFFF',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        zIndex: 15, boxShadow: '0 2px 6px rgba(0,0,0,0.5)',
                      }}>
                        <CheckSquare size={13} aria-hidden="true" />
                      </div>
                    )}
                    {editMode && (
                      <>
                        <div style={{
                          position: 'absolute', top: -4, right: -4,
                          width: 14, height: 14, borderRadius: 7,
                          background: '#1054AE', border: '2px solid #040D18',
                          boxShadow: '0 1px 4px rgba(0,0,0,0.4)', zIndex: 14,
                        }} />
                        <SatinButton
                          variant="primary"
                          disabled={saving}
                          aria-label={`Rotate Table ${tNum}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            pushUndoSnapshot(cloneLayoutSnapshot(positions, rotations));
                            stageTable(table.id);
                            setRotations((prev) => ({ ...prev, [table.id]: ((prev[table.id] || 0) + 90) % 360 }));
                          }}
                          onMouseDown={(e) => e.stopPropagation()}
                          onTouchStart={(e) => e.stopPropagation()}
                          style={{
                            position: 'absolute', bottom: -16, right: -10,
                            width: 44, height: 44, minHeight: 44, borderRadius: 22,
                            zIndex: 14, padding: 0,
                          }}
                        >
                          <RotateCw size={12} color="#fff" />
                        </SatinButton>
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
            dealerFeedAvailable={!missingFeeds.some((f) => String(f).toLowerCase() === 'dealers')}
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

        {/* Lazy-Loaded Live Seat-To-Waitlist Bridge Modal */}
        {waitlistBridge && venueId && (
          <SeatWaitlistBridgeModal
            open={true}
            venueId={venueId}
            table={waitlistBridge.table}
            seatNumber={waitlistBridge.seatNumber}
            openSeatNumbers={waitlistBridge.openSeatNumbers}
            onClose={() => setWaitlistBridge(null)}
            onSuccess={(msg) => {
              setToast({ type: 'success', text: msg });
              fetchAll();
            }}
            onError={(msg) => setToast({ type: 'error', text: msg })}
          />
        )}

        {/* Lazy-Loaded Room-Wide Floor Audit Trail Modal */}
        {showAuditPanel && venueId && (
          <FloorAuditPanel
            open={true}
            venueId={venueId}
            onClose={() => setShowAuditPanel(false)}
          />
        )}

        {/* Lazy-Loaded Floor-Tablet Instant TV Remote Control Drawer */}
        {showTvRemote && venueId && (
          <FloorTvRemoteDrawer
            open={true}
            venueId={venueId}
            onClose={() => setShowTvRemote(false)}
            onToast={setToast}
          />
        )}

        {/* Shared Quick Floor Jump Bar (Cmd+K / Ctrl+K / /) */}
        <FloorQuickJumpBar
          open={showQuickJump}
          onOpenChange={setShowQuickJump}
          tables={tables}
          onPrintPitSheet={handlePrintPitSheet}
          onOpenAuditLog={() => setShowAuditPanel(true)}
        />

        {/* Edit mode instructions */}
        {editMode && (
          <div style={{
            position: 'fixed', bottom: 16, left: '50%', transform: 'translateX(-50%)',
            background: 'rgba(10, 24, 41, 0.92)', border: '1px solid #1054AE60',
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
          background: toast.type === 'success' ? '#1054AE' : '#EF4444',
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

function LandmarkIcon({ kind, size = 14 }) {
  const props = { size, color: '#F2F7FF', 'aria-hidden': true };
  if (kind === 'cage') return <Banknote {...props} />;
  if (kind === 'brush') return <ClipboardList {...props} />;
  if (kind === 'entrance') return <DoorOpen {...props} />;
  if (kind === 'stage') return <Tv {...props} />;
  if (kind === 'bar') return <Wine {...props} />;
  if (kind === 'restrooms') return <Navigation {...props} />;
  return <MapPin {...props} />;
}

function StatPill({ label, value, color }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 16, fontWeight: 800, color }}>{value}</span>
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
          color: filled ? '#040D18' : dot.color,
          transform: turn ? 'rotate(-45deg)' : undefined,
        }}>
          {dot.mark}
        </span>
      )}
    </span>
  );
}

// Layout only: the face, rim and shadow come from SatinButton.
const btnStyle = {
  minWidth: 44,
  minHeight: 44,
  padding: 0,
  flexShrink: 0,
};
