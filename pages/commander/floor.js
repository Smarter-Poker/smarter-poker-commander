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
import { useState, useEffect, useCallback, useRef, memo } from 'react';
import dynamic from 'next/dynamic';
import { busEmit } from '../../src/engine/EventBus';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  RefreshCw, Users, Loader2, Lock, Unlock, Save, Activity,
  RotateCw, LayoutGrid, Bell, Check, Wrench, UserPlus,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useDealerRotationSignal from '../../src/lib/commander/useDealerRotationSignal';
import { hasPermission } from '../../src/lib/commander/roleGuard';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { createFloorRefresh } from '../../src/lib/commander/floorRefresh';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from '../../src/components/commander/shared/ConfirmModal';
import PageHelp from '../../src/components/commander/shared/PageHelp';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../src/hooks/useClientNow';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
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

const FloorTableActionSheet = dynamic(
  () => import('../../src/components/commander/tables/FloorTableActionSheet'),
  { ssr: false }
);

const SeatWaitlistBridgeModal = dynamic(
  () => import('../../src/components/commander/tables/SeatWaitlistBridgeModal'),
  { ssr: false }
);
const FloorQrSpotlightBar = dynamic(
  () => import('../../src/components/commander/tables/FloorQrSpotlightBar'),
  { ssr: false }
);
const TableConciergeQueuePanel = dynamic(
  () => import('../../src/components/commander/floor/TableConciergeQueuePanel'),
  { ssr: false }
);
const FloorCustodyAndBillCounterPanel = dynamic(
  () => import('../../src/components/commander/floor/FloorCustodyAndBillCounterPanel'),
  { ssr: false }
);
const EmergencyFloorPacketModal = dynamic(
  () => import('../../src/components/commander/shared/EmergencyFloorPacketModal'),
  { ssr: false }
);
const RoomIntegritySelfAuditPanel = dynamic(
  () => import('../../src/components/commander/shared/RoomIntegritySelfAuditPanel'),
  { ssr: false }
);
const FloorPitIntegrityPanel = dynamic(
  () => import('../../src/components/commander/floor/FloorPitIntegrityPanel'),
  { ssr: false }
);
const MustMoveChainPanel = dynamic(
  () => import('../../src/components/commander/floor/MustMoveChainPanel'),
  { ssr: false }
);
const TableBalanceAdvisorDrawer = dynamic(
  () => import('../../src/components/commander/tables/TableBalanceAdvisorDrawer'),
  { ssr: false }
);
const TableChangeBoardPanel = dynamic(
  () => import('../../src/components/commander/waitlist/TableChangeBoardPanel'),
  { ssr: false }
);
const FloorPaController = dynamic(
  () => import('../../src/components/commander/FloorPaController'),
  { ssr: false }
);
const EmergencyPaperSheet = dynamic(
  () => import('../../src/components/commander/EmergencyPaperSheet'),
  { ssr: false }
);
const ChipRunnerPanel = dynamic(
  () => import('../../src/components/commander/cashier/ChipRunnerPanel'),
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

const EMPTY_ARR = [];
const DEFAULT_POS = { x: 0, y: 0 };

function computeLowTimeCount(tableSessions) {
  let count = 0;
  for (const sess of tableSessions) {
    if (sess.is_tournament) continue;
    const rem = sess.time_remaining;
    if ((rem != null && Number.isFinite(Number(rem)) && Number(rem) < 900) || sess.is_expired || sess.is_critical) {
      count += 1;
    }
  }
  return count;
}

function computeSeatDots(table, tableSessions, seatSessionsMissing) {
  const maxSeats = table.max_seats || 9;
  const heldMap = (table.features && typeof table.features.held_seats === 'object' && table.features.held_seats) || {};
  const occupiedSeatsFallback = new Set(
    (Array.isArray(table.seats) ? table.seats : [])
      .filter((s) => s.status === 'occupied')
      .map((s) => Number(s.seat_number))
  );

  const knownOccupied = new Set([...occupiedSeatsFallback, ...tableSessions.map((session) => Number(session.seat_number))]);
  const seatsUnconfirmed = knownOccupied.size < (table.current_players || 0) || seatSessionsMissing;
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
}

const FloorTableNode = memo(function FloorTableNode({
  table,
  pos,
  rot,
  zoom,
  editMode,
  saving,
  isDragging,
  anyDragging,
  isSelected,
  dealerName,
  activeCalls,
  tableSessions,
  seatSessionsMissing,
  heatmapMode,
  onSelect,
  onDragStart,
  onRotate,
}) {
  const tNum = table.table_number ?? table.number;
  const status = table.status || 'available';
  const cfg = STATUS_CONFIG[status] || STATUS_CONFIG.available;
  const gameType = (table.game_type || '').toUpperCase();
  const gameColor = GAME_COLORS[gameType] || '#BDD0E2';
  const maxSeats = table.max_seats || 9;
  const occupied = table.current_players || 0;
  const isActive = status === 'in_use';
  const hasCall = activeCalls.length > 0;
  const openMaintenanceIssue = table.features?.maintenance_issue && !table.features.maintenance_issue.resolved_at
    ? table.features.maintenance_issue
    : null;
  const hasMaintenanceBadge = status === 'maintenance' || Boolean(openMaintenanceIssue);
  const seatDots = computeSeatDots(table, tableSessions, seatSessionsMissing);
  const lowTimeCount = computeLowTimeCount(tableSessions);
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
    : (hasCall ? '#EF4444' : isSelected ? '#1054AE' : cfg.color);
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
      id={`floor-table-${table.id}`}
      role={editMode ? undefined : 'button'}
      tabIndex={editMode ? undefined : 0}
      aria-label={editMode ? undefined : `Table ${table.table_number ?? table.number} Details`}
      aria-describedby={`floor-table-seats-${table.id}`}
      aria-expanded={editMode ? undefined : isSelected}
      onKeyDown={event => {
        if (!editMode && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          onSelect(table.id);
        }
      }}
      onMouseDown={(e) => onDragStart(e, table.id)}
      onTouchStart={(e) => onDragStart(e, table.id)}
      onClick={() => {
        if (!editMode && !anyDragging) {
          onSelect(table.id);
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
        contain: 'layout style',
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
            background: '#DC2626', border: '1px solid #F2F7FF',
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

      {/* Edit mode: drag handle + rotate button */}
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
              onRotate(table.id);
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
});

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
  const [waitlistEntries, setWaitlistEntries] = useState([]);
  const [sessionsMap, setSessionsMap] = useState({}); // table_number -> sessions[]
  const [dealerMap, setDealerMap] = useState({}); // table_number -> dealer_name
  const [dealersList, setDealersList] = useState([]);
  const [floorCallsMap, setFloorCallsMap] = useState({}); // table_number -> active calls[]
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [missingFeeds, setMissingFeeds] = useState([]);
  const [editMode, setEditMode] = useState(false);
  const snapToGrid = true;
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [venueId, setVenueId] = useState(null);
  const lastGood = useLastGoodData();
  const { succeed: markLoaded, fail: keepLastGood } = lastGood;
  const [selectedTableId, setSelectedTableId] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [heatmapMode, setHeatmapMode] = useState('normal');
  const [waitlistBridge, setWaitlistBridge] = useState(null); // { table, seatNumber, openSeatNumbers }
  const [floorQrArmed, setFloorQrArmed] = useState(false);
  const [pendingFloorScan, setPendingFloorScan] = useState(null);
  const [conciergeOpen, setConciergeOpen] = useState(false);
  const [transfersOpen, setTransfersOpen] = useState(false);
  const [transferRequestsCount, setTransferRequestsCount] = useState(0);
  const [mustMoveOpen, setMustMoveOpen] = useState(false);
  const [balanceAdvisorOpen, setBalanceAdvisorOpen] = useState(false);
  const [floorPaOpen, setFloorPaOpen] = useState(false);
  const [paperSheetOpen, setPaperSheetOpen] = useState(false);
  const [chipRunnerOpen, setChipRunnerOpen] = useState(false);

  // Lazy-arm FloorQrSpotlightBar only on the first hardware scan so /commander/floor pays 0 chunk overhead on idle load
  useEffect(() => {
    if (floorQrArmed || !venueId || editMode) return undefined;
    const onFirstScan = (event) => {
      if (event?.defaultPrevented) return;
      const d = event?.detail;
      if (!d || (d.kind !== 'member_card' && d.kind !== 'barcode_id' && d.kind !== 'staff_badge')) return;
      event.preventDefault();
      setPendingFloorScan(d);
      setFloorQrArmed(true);
    };
    window.addEventListener('commander:hardware-scan', onFirstScan);
    return () => window.removeEventListener('commander:hardware-scan', onFirstScan);
  }, [floorQrArmed, venueId, editMode]);

  // Minute-precision hydration-safe clock (avoids 1s full-canvas re-renders)
  const [now] = useClientNow({ intervalMs: 15000 });

  // Drag state
  const [draggingId, setDraggingId] = useState(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [positions, setPositions] = useState({}); // { table_id: { x, y } }
  const [rotations, setRotations] = useState({}); // { table_id: degrees }
  const [hasChanges, setHasChanges] = useState(false);
  const [toast, setToast] = useState(null);

  // Multi-step Undo / Redo (Cmd+Z / Cmd+Shift+Z in edit mode) + pinch/pan gesture tracking
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const dragSnapshotRef = useRef(null);
  const dragPushedUndoRef = useRef(false);
  const pinchRef = useRef(null);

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
      const [tablesRes, waitlistRes, gamesRes, rotRes, fcRes, dealersRes, transferRes] = await Promise.all([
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
        commanderFetch(`/api/commander/waitlist/table-transfer?venue_id=${venueId}`, sigOpt)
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
        setWaitlistEntries(arr);
      }

      if (transferRes?.success) {
        const qrTransfers = asArray(apiData(transferRes)?.requests);
        setTransferRequestsCount(qrTransfers.length);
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
          } else unavailable.push('Seat Sessions');
        } catch { unavailable.push('Seat Sessions'); }
      } else {
        setSessionsMap({});
      }
      if (!outdated()) {
        setMissingFeeds(unavailable);
      }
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
    return () => {
      mapRefresh.current = null;
      reader.stop();
    };
  }, [venueId, readMap, fetchAll]);

  useVisibilityPolling(() => { fetchAll(); }, 30000, { enabled: Boolean(venueId) });

  useCommanderSync(venueId, fetchAll, { entities: ['tables', 'games', 'floor_calls', 'dealers', 'waitlist'] });
  useDealerRotationSignal(venueId, fetchAll);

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

  // Computed stats
  const visibleTables = tables;
  const activeTables = visibleTables.filter((t) => t.status === 'in_use');
  const cashActive = activeTables.filter((t) => (t.mode || t.table_purpose || 'cash') !== 'tournament').length;
  const tournamentActive = activeTables.filter((t) => (t.mode || t.table_purpose) === 'tournament').length;
  const openCount = tables.filter((t) => t.status === 'available').length;
  const totalSeats = tables.reduce((s, t) => s + (t.max_seats || 9), 0);
  const occupiedSeats = tables.reduce((s, t) => s + (t.current_players || 0), 0);
  const totalWaiting = Object.values(waitlists || {}).reduce((s, n) => s + n, 0);
  const totalActiveCalls = Object.values(floorCallsMap || {}).reduce((s, arr) => s + arr.length, 0);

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
    let rafId = requestAnimationFrame(() => {
      const node = document.getElementById(`floor-table-${selectedTableId}`);
      const canvas = canvasRef.current;
      if (canvas && node) {
        const targetLeft = Math.max(0, node.offsetLeft - (canvas.clientWidth - node.offsetWidth) / 2);
        const targetTop = Math.max(0, node.offsetTop - (canvas.clientHeight - node.offsetHeight) / 2);
        if (Math.abs(canvas.scrollLeft - targetLeft) > 2 || Math.abs(canvas.scrollTop - targetTop) > 2) {
          canvas.scrollTo({ left: targetLeft, top: targetTop });
        }
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [selectedTableId, zoom]);

  const getElapsed = (startedAt) => {
    if (!startedAt || !now) return '';
    const diff = Math.floor((now - new Date(startedAt)) / 1000);
    if (diff < 0) return '';
    const h = Math.floor(diff / 3600);
    const m = Math.floor((diff % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  };

  const seatSessionsMissing = missingFeeds.some((f) => String(f).toLowerCase() === 'seat sessions');
  const getSeatDots = (table) => {
    const tNum = table.table_number ?? table.number;
    return computeSeatDots(table, sessionsMap[tNum] || EMPTY_ARR, seatSessionsMissing);
  };

  const handleDragStartRef = useRef(null);
  handleDragStartRef.current = handleDragStart;
  const onDragStartTable = useCallback((e, tableId) => {
    handleDragStartRef.current?.(e, tableId);
  }, []);

  const handleRotateTableRef = useRef(null);
  handleRotateTableRef.current = (tableId) => {
    pushUndoSnapshot(cloneLayoutSnapshot(positions, rotations));
    stageTable(tableId);
    setRotations((prev) => ({ ...prev, [tableId]: ((prev[tableId] || 0) + 90) % 360 }));
  };
  const onRotateTable = useCallback((tableId) => {
    handleRotateTableRef.current?.(tableId);
  }, []);

  const onSelectTable = useCallback((tableId) => {
    setSelectedTableId((prev) => (prev === tableId ? null : tableId));
  }, []);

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

        {/* Compact Top Bar — 3-4 controls max */}
        <div data-page-bar="" style={{ padding: '8px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, background: '#0A1829', borderBottom: '1px solid #2A4560', flexShrink: 0 }}>
          <p role="status" style={{ fontSize: 12, color: '#BDD0E2', fontWeight: 600, margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Activity size={14} color="#F2F7FF" aria-hidden="true" />
            {loading ? 'Loading Floor Map…' : loadError ? 'Floor Map Unavailable' : <>{formatClientTime(now, { hour: 'numeric', minute: '2-digit' })} · {tables.length} Tables · {occupiedSeats}/{totalSeats} Seats</>}
          </p>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            {!editMode ? (
              <>
                <div role="group" aria-label="Floor Map Filter" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  {[
                    { key: 'normal', label: 'All' },
                    { key: 'open_seats', label: 'Open Seats' },
                    { key: 'floor_calls', label: totalActiveCalls > 0 ? `Floor Calls (${totalActiveCalls})` : 'Floor Calls' },
                  ].map((f) => (
                    <SatinChip
                      key={f.key}
                      selected={heatmapMode === f.key}
                      tone={f.key === 'floor_calls' && totalActiveCalls > 0 ? 'danger' : 'default'}
                      onClick={() => setHeatmapMode(f.key)}
                      style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
                    >
                      {f.label}
                    </SatinChip>
                  ))}
                </div>
                <SatinButton disabled={!tables.length} onClick={fitRoom} style={{ ...btnStyle, width: 'auto', padding: '0 12px' }}>
                  Fit Room
                </SatinButton>
                {canEdit && (
                  <SatinButton
                    disabled={loading || Boolean(loadError) || saving}
                    onClick={() => {
                      setEditMode(true);
                      setSelectedTableId(null);
                    }}
                    aria-label="Edit Layout"
                    style={{ ...btnStyle, width: 'auto', padding: '0 12px', gap: 6 }}
                  >
                    <Lock size={15} color="#9FB3C8" />
                    Edit Layout
                  </SatinButton>
                )}
              </>
            ) : (
              <>
                <SatinButton
                  disabled={saving}
                  onClick={handleAutoArrange}
                  aria-label="Auto-Arrange Grid"
                  style={{ ...btnStyle, width: 'auto', padding: '0 12px', gap: 5, color: '#BDD0E2', fontSize: 12, fontWeight: 700 }}
                >
                  <LayoutGrid size={14} /> Auto-Arrange
                </SatinButton>
                {hasChanges && (
                  <SatinButton
                    disabled={saving}
                    style={{ ...btnStyle, width: 'auto', padding: '0 12px' }}
                    onClick={() => {
                      dirtyTables.current.clear();
                      setUndoStack([]);
                      setRedoStack([]);
                      setPositions(savedLayout.current.positions);
                      setRotations(savedLayout.current.rotations);
                      setHasChanges(false);
                      setEditMode(false);
                      fetchAll();
                    }}
                  >
                    Discard
                  </SatinButton>
                )}
                {hasChanges && (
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
                <SatinButton
                  pressed={true}
                  disabled={saving || hasChanges}
                  onClick={() => {
                    setEditMode(false);
                    setSelectedTableId(null);
                  }}
                  aria-label="Done Editing Layout"
                  style={{ ...btnStyle, width: 'auto', padding: '0 12px', gap: 6 }}
                >
                  <Unlock size={15} color="#F2F7FF" />
                  Done
                </SatinButton>
              </>
            )}

            {saved && (
              <span style={{ fontSize: 12, color: '#F2F7FF', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Check size={14} /> Saved
              </span>
            )}

            {venueId && !editMode && (
              <EmergencyFloorPacketModal
                venueId={venueId}
                triggerLabel="Emergency Packet"
              />
            )}
            {venueId && !editMode && (
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                aria-expanded={mustMoveOpen}
                onClick={() => setMustMoveOpen((prev) => !prev)}
                data-testid="floor-toggle-must-move-chain"
                style={{ ...btnStyle, width: 'auto', padding: '0 10px' }}
              >
                {mustMoveOpen ? 'Hide Must-Move Chain' : 'Open Must-Move Chain'}
              </SatinButton>
            )}
            {venueId && !editMode && (
              <SatinButton
                type="button"
                variant={transferRequestsCount > 0 ? 'primary' : 'secondary'}
                size="sm"
                aria-expanded={transfersOpen}
                onClick={() => setTransfersOpen((prev) => !prev)}
                data-testid="floor-toggle-table-transfers"
                style={{ ...btnStyle, width: 'auto', padding: '0 10px' }}
              >
                {transfersOpen
                  ? 'Hide Table Transfers'
                  : (transferRequestsCount > 0 ? `Table Transfers (${transferRequestsCount})` : 'Table Transfers')}
              </SatinButton>
            )}
            {venueId && !editMode && (
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                aria-expanded={conciergeOpen}
                onClick={() => setConciergeOpen((prev) => !prev)}
                data-testid="floor-toggle-concierge-queue"
                style={{ ...btnStyle, width: 'auto', padding: '0 10px' }}
              >
                {conciergeOpen ? 'Hide Requests' : 'Requests'}
              </SatinButton>
            )}
            {venueId && !editMode && (
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setBalanceAdvisorOpen(true)}
                data-testid="floor-open-ai-table-balance"
                className="min-h-[44px] px-3 text-xs font-semibold"
              >
                AI Table Balance
              </SatinButton>
            )}
            {venueId && !editMode && (
              <SatinButton
                type="button"
                variant={floorPaOpen ? 'primary' : 'secondary'}
                size="sm"
                aria-expanded={floorPaOpen}
                onClick={() => setFloorPaOpen((prev) => !prev)}
                data-testid="floor-toggle-pa-controller"
                style={{ ...btnStyle, width: 'auto', padding: '0 10px' }}
              >
                {floorPaOpen ? 'Hide Floor PA' : 'Floor PA'}
              </SatinButton>
            )}
            {venueId && !editMode && (
              <SatinButton
                type="button"
                variant={chipRunnerOpen ? 'primary' : 'secondary'}
                size="sm"
                aria-expanded={chipRunnerOpen}
                onClick={() => setChipRunnerOpen((prev) => !prev)}
                data-testid="floor-toggle-chip-runner"
                style={{ ...btnStyle, width: 'auto', padding: '0 10px' }}
              >
                {chipRunnerOpen ? 'Hide Chip Runner' : 'Chip Runner'}
              </SatinButton>
            )}
            {venueId && !editMode && (
              <SatinButton
                type="button"
                variant={paperSheetOpen ? 'primary' : 'secondary'}
                size="sm"
                aria-expanded={paperSheetOpen}
                onClick={() => setPaperSheetOpen((prev) => !prev)}
                data-testid="floor-toggle-emergency-paper-sheet"
                style={{ ...btnStyle, width: 'auto', padding: '0 10px' }}
              >
                {paperSheetOpen ? 'Hide Paper DR' : 'Paper DR Sheet'}
              </SatinButton>
            )}
            <SatinButton onClick={() => fetchAll()} style={btnStyle} aria-label="Refresh Floor Map">
              <RefreshCw size={15} color="#BDD0E2" />
            </SatinButton>
            <PageHelp
              title="Floor Map"
              summary="Live Map Of The Poker Room. Tap Any Table For Quick Actions Or Tap Edit Layout To Drag And Save Table Positions."
            />
          </div>
        </div>

        {missingFeeds.length > 0 && !loadError && <p role="status" className="px-4 py-2 text-sm text-white">
          Could Not Refresh {missingFeeds.join(', ')}. Refresh The Floor Map To Retry.
        </p>}
        {!loading && !loadError && (
          <div style={{ padding: '6px 16px', display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', background: '#040D18', borderBottom: '1px solid #2A4560', flexShrink: 0 }}>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
              <StatPill label="Cash" value={cashActive} color="#F2F7FF" />
              <StatPill label="Tourney" value={tournamentActive} color="#F2F7FF" />
              <StatPill label="Open" value={openCount} color="#F2F7FF" />
              {totalWaiting > 0 && <StatPill label="Waiting" value={totalWaiting} color="#F2F7FF" />}
              {totalActiveCalls > 0 && <StatPill label="Floor Calls" value={totalActiveCalls} color="#EF4444" />}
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
                if (st?.meta?.kind === 'layout') {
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
        {/* Error banner */}
        {loadError && (
          <div style={{
            padding: '10px 16px', background: 'rgba(239,68,68,0.15)', borderBottom: '1px solid #EF444450',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12,
          }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#EF4444' }}>{loadError}</span>
            <SatinButton
              variant="danger"
              onClick={() => fetchAll()}
              style={{ minHeight: 44, padding: '0 14px', fontWeight: 700, fontSize: 12 }}
            >
              Retry
            </SatinButton>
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
              {visibleTables.map((table) => {
                const tNum = table.table_number ?? table.number;
                return (
                  <FloorTableNode
                    key={table.id}
                    table={table}
                    pos={positions[table.id] || DEFAULT_POS}
                    rot={rotations[table.id] || 0}
                    zoom={zoom}
                    editMode={editMode}
                    saving={saving}
                    isDragging={draggingId === table.id}
                    anyDragging={Boolean(draggingId)}
                    isSelected={selectedTableId === table.id}
                    dealerName={dealerMap[tNum] || ''}
                    activeCalls={floorCallsMap[tNum] || EMPTY_ARR}
                    tableSessions={sessionsMap[tNum] || EMPTY_ARR}
                    seatSessionsMissing={seatSessionsMissing}
                    heatmapMode={heatmapMode}
                    onSelect={onSelectTable}
                    onDragStart={onDragStartTable}
                    onRotate={onRotateTable}
                  />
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

        {/* Lazy-Loaded Must-Move Chain Panel (collapsed by default so 0 duplicate player_name nodes mount on page load) */}
        {venueId && !editMode && mustMoveOpen && (
          <div style={{ maxWidth: 1200, margin: '8px auto 0', padding: '0 16px', width: '100%' }}>
            <MustMoveChainPanel
              venueId={venueId}
              tables={tables}
              onClose={() => setMustMoveOpen(false)}
              onNotify={(msg) => setToast({ type: msg?.type || 'success', text: msg?.text || String(msg || '') })}
            />
          </div>
        )}

        {/* Lazy-Loaded At-Seat QR Table-Transfer & Seat-Preference Board */}
        {venueId && !editMode && (transfersOpen || transferRequestsCount > 0) && (
          <div style={{ maxWidth: 1200, margin: '8px auto 0', padding: '0 16px', width: '100%' }}>
            <TableChangeBoardPanel
              venueId={venueId}
              tables={tables}
              nowMs={now ? now.getTime() : null}
              onToast={setToast}
              onRefresh={fetchAll}
              onTransferCountChange={setTransferRequestsCount}
            />
          </div>
        )}

        {/* Lazy-Loaded Live Seat-Plaque Concierge Queue (mounted on demand to preserve 4x-CPU tablet latency) */}
        {venueId && !editMode && conciergeOpen && (
          <div style={{ maxWidth: 1200, margin: '8px auto 0', padding: '0 16px' }}>
            <TableConciergeQueuePanel
              venueId={venueId}
              onClose={() => setConciergeOpen(false)}
              onNotify={(msg) => setToast({ type: msg?.type || 'success', text: msg?.text || String(msg || '') })}
            />
          </div>
        )}

        {venueId && !editMode && floorPaOpen && (
          <div style={{ maxWidth: 1200, margin: '8px auto 0', padding: '0 16px', width: '100%' }}>
            <FloorPaController />
          </div>
        )}

        {venueId && !editMode && chipRunnerOpen && (
          <div style={{ maxWidth: 1200, margin: '8px auto 0', padding: '0 16px', width: '100%' }}>
            <ChipRunnerPanel venueId={venueId} />
          </div>
        )}

        {venueId && !editMode && paperSheetOpen && (
          <div style={{ maxWidth: 1200, margin: '8px auto 0', padding: '0 16px', width: '100%' }}>
            <EmergencyPaperSheet venueId={venueId} />
          </div>
        )}

        {venueId && !editMode && (
          <div style={{ maxWidth: 1200, margin: '8px auto 0', padding: '0 16px', width: '100%' }}>
            <RoomIntegritySelfAuditPanel venueId={venueId} compact onNotify={setToast} />
          </div>
        )}

        {venueId && !editMode && (
          <div style={{ maxWidth: 1200, margin: '8px auto 0', padding: '0 16px', width: '100%' }}>
            <FloorCustodyAndBillCounterPanel venueId={venueId} onNotify={setToast} />
            <div style={{ marginTop: 8 }}>
              <FloorPitIntegrityPanel venueId={venueId} onNotify={setToast} />
            </div>
          </div>
        )}

        {/* Lazy-Loaded Floor QR & Dealer Badge Spotlight (mounted only after first hardware scan) */}
        {venueId && !editMode && floorQrArmed && (
          <div style={{ position: 'fixed', bottom: 16, left: 16, right: 16, maxWidth: 680, margin: '0 auto', zIndex: 45 }}>
            <FloorQrSpotlightBar
              venueId={venueId}
              tables={tables}
              sessions={sessionsMap}
              waitlist={waitlistEntries}
              disabled={Boolean(waitlistBridge)}
              selectedTableId={selectedTableId}
              initialScan={pendingFloorScan}
              onInitialScanConsumed={() => setPendingFloorScan(null)}
              onSelectTable={(idOrObj) => {
                const nextId = typeof idOrObj === 'object' ? idOrObj?.id : idOrObj;
                if (nextId) setSelectedTableId(nextId);
              }}
              onRefreshTables={() => fetchAll()}
              onToast={setToast}
            />
          </div>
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

        {balanceAdvisorOpen && venueId && (
          <TableBalanceAdvisorDrawer
            open={balanceAdvisorOpen}
            onClose={() => setBalanceAdvisorOpen(false)}
            venueId={venueId}
            onJumpToTable={(sug) => {
              if (sug?.fromTable?.id) setSelectedTableId(sug.fromTable.id);
            }}
            onOpenSeatMove={(sug) => {
              if (sug?.fromTable?.id) setSelectedTableId(sug.fromTable.id);
            }}
          />
        )}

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
              Drag Tables To Match Your Room Layout · {hasChanges ? 'Unsaved Changes' : 'Saved'}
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
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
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
        fontSize: showMark ? Math.round(size * 0.6) : undefined,
        fontWeight: 800,
        lineHeight: 1,
        color: filled ? '#040D18' : dot.color,
        ...shapeStyle,
      }}
    >
      {showMark ? (
        turn ? (
          <span aria-hidden="true" style={{ transform: 'rotate(-45deg)' }}>
            {dot.mark}
          </span>
        ) : (
          dot.mark
        )
      ) : null}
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
