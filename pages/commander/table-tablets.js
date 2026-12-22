/**
 * Table Tablets - Dealer View Dashboard
 * /commander/table-tablets
 *
 * Shows all tables with inline dealer view matching the Table Management visuals:
 * - Poker table image with positioned seat badges (avatars, names, timers)
 * - Dealer "D" badge on each table
 * - Fullscreen popup when a table is clicked
 * Tapping a table opens a fullscreen overlay with real-time seat data.
 */
import useClubBranding from '../../src/lib/commander/useClubBranding';
import tableHeading from '../../src/components/commander/tables/TableSessionHeading.module.css';
import FloorTableNumber from '../../src/components/commander/tables/FloorTableNumber';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
const MysteryChestOverlay = dynamic(() => import('../../src/components/commander/MysteryChestOverlay'), { ssr: false });
import Head from 'next/head';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import { Loader2, Battery, BatteryCharging, BatteryLow, Wifi, WifiOff, Camera, CameraOff, Printer, Tablet, ScanLine } from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinPanel } from '../../src/components/commander/shared/Satin';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../src/lib/commander/commanderFetch';
import { useConfirmAction } from "../../src/components/commander/shared/ConfirmModal";
import PageBar from '../../src/components/commander/shared/PageBar';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import BackgroundPicker, { useTabletBackground } from '../../src/components/commander/tablets/BackgroundPicker';
import { tabletRoomStyle } from '../../src/lib/commander/tabletBackground';
import { tabletTheme } from '../../src/lib/commander/tabletTheme';
import TabletFeltIdentity from '../../src/components/commander/tablets/TabletFeltIdentity';
import useTabletPlayerPress from '../../src/hooks/useTabletPlayerPress';
import SeatPortrait from '../../src/components/commander/tablets/SeatPortrait';
import { computeSeatPositions } from '../../src/components/commander/tablets/landscapeSeats';
import ClubArenaTableFelt, { clubArenaRoomStyle, clubArenaDealerPuckStyle, seatScale, seatClass, SEAT_BOX_CLASS, SEAT_BOX_STYLE } from '../../src/components/commander/shared/ClubArenaTable';
import { apiData, asArray, readJson, apiError } from '../../src/lib/commander/apiShape';
import { saveCashChipCount } from '../../src/lib/commander/saveCashChipCount';
import { cashClockUrgent } from '../../src/lib/commander/cashClockUrgent';
import { tabletHaptic } from '../../src/lib/commander/tabletFeedback';
import { playSuccess } from '../../src/lib/commander/soundEngine';
import { floorAttentionRows, floorFeeds } from '../../src/lib/commander/floorAttention';
import useLastGoodData from '../../src/lib/commander/useLastGoodData';
import FloorDataStatus from '../../src/components/commander/shared/FloorDataStatus';
import { floorOperationKey, finishFloorOperation } from '../../src/lib/commander/floorOperationKey';
import {
    useFloorWriteRecovery,
    FloorWriteRecoveryBanner,
    isNetworkInterruptionError,
} from '../../src/lib/commander/floorReconnectRecovery';
import { supabase } from '../../src/lib/supabase';
import { HARDWARE_SCAN_EVENT, classifyHardwareScan, isStaffBadgeScan } from '../../src/lib/commander/hardwareWedge';
import { cameraFailureText, hardwareSeatScan } from '../../src/lib/commander/seatScanInput';
import { formatTableMoveSlip, autoPrintReceipt } from '../../src/lib/commander/receiptTemplates';
import {
    DEVICE_CREDENTIAL_HEADER,
    clearDeviceCredential,
    getDeviceCredential,
    storeDeviceCredential,
} from '../../src/lib/commander/tabletCredentialClient';
import {
    exitTabletFullscreen,
    requestTabletFullscreen,
} from '../../src/lib/commander/tabletQuickPair';
import {
    IPAD_PWA_HINT_DISMISSED_KEY,
    computeFleetHealthAlerts,
    computeScheduledDimLevel,
    createTabletTabGuard,
    detectWeakCharger,
    formatDealerDownMinutes,
    readTabletDimLevel,
    shouldShowIpadPwaInstallHint,
    triggerTabletScanFeedback,
    writeTabletDimLevel,
} from '../../src/lib/commander/tabletKioskGuards';
import { startNfcBadgeListener } from '../../src/lib/commander/nfcBadgeReader';
import TabletKioskErrorBoundary from '../../src/components/commander/tablets/TabletKioskErrorBoundary';
import { listPendingActions, removePendingAction, retryPendingAction } from '../../src/lib/commander/offlineActionQueue';
import {
    acquireTabletCameraStream,
    computeAdaptiveScanDelayMs,
    formatCameraError,
    recordCameraScanMetric,
} from '../../src/lib/commander/cameraErrors';
import { collectTabletTelemetry } from '../../src/lib/commander/tabletTelemetry';
import {
    getPreferredTabletCameraFacing,
    playScanTone,
    setPreferredTabletCameraFacing,
} from '../../src/lib/commander/scanFeedback';
import {
    enqueuePendingAction,
    isNetworkWriteError,
} from '../../src/lib/commander/offlineActionQueue';

const TableTabletModals = dynamic(
    () => import('../../src/components/commander/tablets/TableTabletModals'),
    { ssr: false }
);
const FloorQuickJumpBar = dynamic(
    () => import('../../src/components/commander/floor/FloorQuickJumpBar'),
    { ssr: false }
);
const TabletFleetPanels = dynamic(
    () => import('../../src/components/commander/tablets/TabletFleetPanels'),
    { ssr: false }
);
const FullscreenTableChrome = dynamic(
    () => import('../../src/components/commander/tablets/TabletFleetPanels').then((m) => m.FullscreenTableChrome),
    { ssr: false }
);
const FloorReadinessDiagnosticModal = dynamic(
    () => import('../../src/components/commander/tablets/FloorReadinessDiagnosticModal'),
    { ssr: false }
);
const TableDirectiveModal = dynamic(
    () => import('../../src/components/commander/tablets/TableDirectiveModal'),
    { ssr: false }
);
const FleetPairingQrSheetModal = dynamic(
    () => import('../../src/components/commander/tablets/FleetPairingQrSheetModal'),
    { ssr: false }
);
const TabletQuickPairModal = dynamic(
    () => import('../../src/components/commander/tablets/TabletQuickPairModal'),
    { ssr: false }
);
const TabletKioskEnhancementsModal = dynamic(
    () => import('../../src/components/commander/tablets/TabletKioskEnhancementsModal'),
    { ssr: false }
);

const STATUS_BADGE = {
    in_use: { bg: '#1054AE', label: 'Active' },
    available: { bg: '#1054AE', label: 'Open' },
    reserved: { bg: '#1054AE', label: 'Reserved' },
    maintenance: { bg: '#6B7280', label: 'Maint.' } };

// Full game type name mapping - never show abbreviations to dealers
const GAME_TYPE_MAP = {
    nlh: 'No Limit Hold\'em', nolimit: 'No Limit Hold\'em',
    plo: 'Pot Limit Omaha', potlimitomaha: 'Pot Limit Omaha',
    plh: 'Pot Limit Hold\'em',
    lh: 'Limit Hold\'em', limit: 'Limit Hold\'em',
    lo: 'Limit Omaha',
    mix: 'Mixed Games', mixed: 'Mixed Games',
    plo5: 'PLO 5-Card', plo6: 'PLO 6-Card',
    stud: 'Seven Card Stud', razz: 'Razz',
    horse: 'H.O.R.S.E.' };
function getFullGameName(type) {
    if (!type) return 'Cash Game';
    return GAME_TYPE_MAP[type.toLowerCase()] || type.toUpperCase();
}
// 2026-08-19: surface the server's real message instead of "Network error".
// Every handler below used to `throw` on !res.ok BEFORE reading the response
// body, so a 400 ("Insufficient time balance"), a 401 (staff session expired)
// or a 409 (ambiguous venue) all reached the dealer as a generic "Network
// error" - the actionable detail the API had already sent was discarded one
// line too early. This reads the body regardless of status and normalises the
// two error shapes the Commander APIs use (`error: 'text'` and
// `error: { code, message }`).
async function parseApiResponse(res) {
    let json = null;
    try { json = await res.json(); } catch (e) { /* empty or non-JSON body */ }
    if (!res.ok) {
        const fallback = res.status === 401 ? 'Session Expired - Sign In Again'
            : res.status === 403 ? 'Not Permitted For This Venue'
            : `Request Failed (${res.status})`;
        const msg = apiError(json, fallback);
        return { ...(json || {}), success: false, error: msg, httpStatus: res.status };
    }
    if (json && json.success === false) {
        return { ...json, error: apiError(json, 'Request Failed'), httpStatus: res.status };
    }
    return { ...(json || {}), httpStatus: res.status };
}

export function formatOrdinal(n) {
    const num = Number(n);
    if (!Number.isFinite(num) || num <= 0) return String(n ?? '');
    const mod100 = num % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
    const mod10 = num % 10;
    if (mod10 === 1) return `${num}st`;
    if (mod10 === 2) return `${num}nd`;
    if (mod10 === 3) return `${num}rd`;
    return `${num}th`;
}

export function isTournamentSeatPendingVerification(seatTaken) {
    if (!seatTaken || typeof seatTaken !== 'object') return false;
    return Boolean(
        seatTaken.pending_verification
        || seatTaken.verified === false
        || seatTaken.status === 'registered'
        || seatTaken.status === 'seated'
    );
}

export function mergeDeviceTokenTelemetry(displayMap, tokenPayload) {
    const out = {};
    if (displayMap && typeof displayMap === 'object') {
        for (const [k, list] of Object.entries(displayMap)) {
            out[String(k)] = Array.isArray(list) ? list.map((d) => ({ ...d })) : [];
        }
    }
    const payload = tokenPayload && typeof tokenPayload === 'object' ? tokenPayload : {};
    const devices = [
        ...asArray(payload.devices),
        ...asArray(payload.tables).flatMap((t) => (Array.isArray(t?.devices) ? t.devices : (t && t.table_number != null ? [t] : []))),
    ];
    for (const dev of devices) {
        if (!dev || typeof dev !== 'object') continue;
        const fromId = typeof dev.device_id === 'string' ? dev.device_id.match(/-table-(\d+)(?:-|$)/)?.[1] : null;
        const tableNum = dev.table_number ?? dev.config?.table_number ?? dev.number ?? (fromId ? Number(fromId) : null);
        if (tableNum === null || tableNum === undefined || tableNum === '') continue;
        const key = String(tableNum);
        const bucket = (out[key] ||= []);
        const pairingId = dev.pairing_id || null;
        const devId = dev.device_id || null;
        const idx = bucket.findIndex((existing) => (
            (devId && existing.device_id === devId)
            || (pairingId && (existing.pairing_id === pairingId || String(existing.device_id || '').includes(pairingId)))
        ));
        const telemetryPatch = {
            ...(dev.telemetry !== undefined ? { telemetry: dev.telemetry } : {}),
            ...(typeof dev.low_battery === 'boolean' ? { low_battery: dev.low_battery } : {}),
            ...(typeof dev.sync_degraded === 'boolean' ? { sync_degraded: dev.sync_degraded } : {}),
            ...(dev.battery_pct !== undefined ? { battery_pct: dev.battery_pct } : {}),
            ...(dev.battery_charging !== undefined ? { battery_charging: dev.battery_charging } : {}),
            ...(dev.sync_mode !== undefined ? { sync_mode: dev.sync_mode } : {}),
            ...(dev.camera_permission !== undefined ? { camera_permission: dev.camera_permission } : {}),
        };
        if (idx >= 0) {
            bucket[idx] = {
                ...bucket[idx],
                ...telemetryPatch,
                is_online: typeof bucket[idx].is_online === 'boolean' ? bucket[idx].is_online : Boolean(dev.is_online),
                last_heartbeat: bucket[idx].last_heartbeat || dev.last_heartbeat || dev.telemetry?.telemetry_at || null,
            };
        } else if (bucket.length > 0 && !devId && !pairingId) {
            bucket[0] = { ...bucket[0], ...telemetryPatch };
        } else {
            bucket.push({
                device_id: devId || (pairingId ? `paired-table-${key}-${pairingId}` : `paired-table-${key}`),
                pairing_id: pairingId,
                pairing_label: dev.pairing_label || (pairingId ? String(pairingId).slice(-8).toUpperCase() : undefined),
                table_number: Number(tableNum),
                is_online: Boolean(dev.is_online),
                last_heartbeat: dev.last_heartbeat || dev.telemetry?.telemetry_at || null,
                ...telemetryPatch,
            });
        }
    }
    return out;
}

export function summarizeTableTelemetry(devices) {
    const list = Array.isArray(devices) ? devices : [];
    if (list.length === 0) return null;
    const primary = list.find((d) => d?.is_online) || list[0];
    const tel = primary?.telemetry && typeof primary.telemetry === 'object' ? primary.telemetry : {};
    const cfg = primary?.config && typeof primary.config === 'object' ? primary.config : {};
    const rawPct = tel.battery_pct ?? primary?.battery_pct ?? cfg.battery_pct ?? primary?.battery_level ?? cfg.battery_level ?? null;
    let pct = null;
    if (rawPct !== null && rawPct !== undefined && rawPct !== '') {
        const n = Number(rawPct);
        if (Number.isFinite(n) && n >= 0) {
            pct = n > 0 && n <= 1 && tel.battery_pct === undefined && primary?.battery_pct === undefined && cfg.battery_pct === undefined
                ? Math.round(n * 100)
                : Math.min(100, Math.round(n));
        }
    }
    const chargingRaw = tel.battery_charging ?? primary?.battery_charging ?? cfg.battery_charging ?? primary?.is_charging ?? cfg.is_charging;
    const charging = typeof chargingRaw === 'boolean' ? chargingRaw : null;
    const lowBattery = Boolean(
        primary?.low_battery === true
        || tel.low_battery === true
        || (pct !== null && pct < 15 && charging !== true)
    );
    const rawSync = String(tel.sync_mode ?? primary?.sync_mode ?? cfg.sync_mode ?? '').trim().toLowerCase();
    const isOnline = Boolean(primary?.is_online);
    const syncDegraded = Boolean(
        primary?.sync_degraded === true
        || tel.sync_degraded === true
        || rawSync === 'polling'
        || rawSync === 'degraded'
    );
    let syncMode = 'offline';
    if (!isOnline || rawSync === 'offline') syncMode = 'offline';
    else if (syncDegraded) syncMode = 'polling';
    else syncMode = 'live';
    const rawCam = String(tel.camera_permission ?? primary?.camera_permission ?? cfg.camera_permission ?? '').trim().toLowerCase();
    const cameraPermission = ['granted', 'denied', 'prompt', 'unavailable'].includes(rawCam) ? rawCam : null;
    return { pct, charging, lowBattery, syncMode, syncDegraded, cameraPermission, isOnline };
}

export function reconcileFleetWrite(pending, { freshDisplays = null, freshDirectives = null, readinessDetails = null } = {}) {
    const meta = pending?.meta || {};
    if (meta.kind === 'send_directive' && Array.isArray(freshDirectives)) {
        const matched = freshDirectives.some((d) => (
            d && d.message === meta.payload?.message
            && JSON.stringify(d.target_tables) === JSON.stringify(meta.payload?.target_tables)
        ));
        if (matched) return { confirmed: true, message: 'Floor Directive Confirmed After Reconnect' };
    }
    if (meta.kind === 'dismiss_directive' && Array.isArray(freshDirectives)) {
        const stillActive = freshDirectives.some((d) => d && String(d.id) === String(meta.directiveId));
        if (!stillActive) return { confirmed: true, message: 'Directive Dismissal Confirmed After Reconnect' };
    }
    if (meta.kind === 'revoke_device' && freshDisplays) {
        const devices = freshDisplays[meta.tableNumber] || [];
        const stillPresent = devices.some((d) => d.device_id === meta.deviceId);
        if (!stillPresent) return { confirmed: true, message: 'Tablet Revocation Confirmed After Reconnect' };
    }
    if (meta.kind === 'revoke_table' && freshDisplays) {
        const devices = freshDisplays[meta.tableNumber] || [];
        if (devices.length === 0) return { confirmed: true, message: 'Table Revocation Confirmed After Reconnect' };
    }
    if (meta.kind === 'unpair_all' && freshDisplays) {
        const remaining = Object.values(freshDisplays).flat();
        if (remaining.length === 0) return { confirmed: true, message: 'All Tablets Unpair Confirmed After Reconnect' };
    }
    if (meta.kind === 'ping_tablet' && Array.isArray(readinessDetails)) {
        const cutoffMs = Number(meta.startedAt || pending?.interruptedAt || 0) - 5000;
        const matched = readinessDetails.find((d) => (
            Number(d?.table_number) === Number(meta.tableNumber)
            && d?.ping_requested_at
            && Date.parse(d.ping_requested_at) >= cutoffMs
        ));
        if (matched) {
            return {
                confirmed: true,
                message: `Ping For Table ${meta.tableNumber} Confirmed After Reconnect`,
                ping_requested_at: matched.ping_requested_at,
            };
        }
    }
    if (meta.kind === 'reassign_tablet' && freshDisplays) {
        const p = meta.payload || {};
        const fromDevices = freshDisplays[p.from_table] || [];
        const stillOnOldTable = p.device_id
            ? fromDevices.some((d) => d.device_id === p.device_id)
            : fromDevices.length > 0;
        if (!stillOnOldTable) {
            return { confirmed: true, message: `Tablet Reassignment To Table ${p.to_table} Confirmed After Reconnect` };
        }
    }
    return { confirmed: false };
}

// Resolve against the latest snapshot. A removed table must never remain
// actionable or silently switch to a different table reusing the same number.
const resolveTabletSelection = (tables, selection, venueId) => {
    if (!selection) return null;
    return tables.find(t => t
        && (t.venue_id == null || String(t.venue_id) === String(venueId))
        && String(t.table_number ?? t.number) === String(selection.table_number ?? selection.number)
        && (selection.id == null || String(t.id) === String(selection.id))
    ) || null;
};

function isTournamentTable(table) {
    // Match the server's isTournamentTableRow even during a mode transition.
    return Boolean(table && (table.mode === 'tournament'
        || table.table_purpose === 'tournament' || table.tournament_id));
}
function formatStakes(stakes) {
    if (!stakes) return '';
    // Already has $ → return as is
    if (stakes.includes('$')) return stakes;
    // Format: "1/2" → "$1/$2"
    const parts = stakes.split('/');
    return parts.map(p => `$${p.trim()}`).join('/');
}

function formatTime(seconds) {
    if (!seconds || seconds <= 0) return '0:00';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
}

export function getTimerColor(seconds) {
    if (seconds <= 0) return '#EF4444';
    if (seconds <= 300) return '#EF4444';   // < 5 min - red
    if (seconds <= 900) return '#FCA5A5';   // < 15 min - low-time warning (SMARTERDESIGN alert frost)
    return '#1054AE';                       // normal cobalt
}

// ── Haptic feedback for tablet buttons ──
// Uses navigator.vibrate() where supported (Android tablets).
// On iOS, audio cues go through the shared soundEngine singleton.
function haptic(intensity = 'medium') {
    tabletHaptic(intensity === 'light' ? 10 : intensity === 'heavy' ? 50 : 25);
}

export default function TableTabletsPage() {
  const { clubName: receiptClubName, logoUrl: receiptClubLogo } = useClubBranding();
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  useEffect(() => { busEmit.sessionStart('commander-table-tablets'); }, []);
    const router = useRouter();
    const [tables, setTables] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [venueId, setVenueId] = useState(null);
    const lastGood = useLastGoodData();
    const { succeed: markLoaded, fail: keepLastGood } = lastGood;
    const [venueName, setVenueName] = useState('');
    // Fullscreen table popup
    const [selectedTable, setFullscreenTable] = useState(null);
    const [dealerMap, setDealerMap] = useState({}); // table_number -> { name, dealer_id }
    // Dealer scan state
    const [scanningTable, setScanningTable] = useState(null);
    const [scanCameraActive, setScanCameraActive] = useState(false);
    const [scanResult, setScanResult] = useState(null);
    const [scanError, setScanError] = useState('');
    const [dealerScanSubmitting, setDealerScanSubmitting] = useState(false);
    const [manualDealerCode, setManualDealerCode] = useState('');
    const [dealerCameraFacing, setDealerCameraFacing] = useState(() => getPreferredTabletCameraFacing('user'));
    const [dealerTorchSupported, setDealerTorchSupported] = useState(false);
    const [dealerTorchOn, setDealerTorchOn] = useState(false);
    const [dealerCameraPaused, setDealerCameraPaused] = useState(false);
    const [undoingDealerPush, setUndoingDealerPush] = useState(false);
    const [manualSeatCode, setManualSeatCode] = useState('');
    const [seatCameraFacing, setSeatCameraFacing] = useState('environment');
    const dealerCameraSessionRef = useRef(0);
    const dealerModalOpenRef = useRef(false);
    dealerModalOpenRef.current = Boolean(scanningTable);
    const dealerMountedRef = useRef(true);
    useEffect(() => {
        dealerMountedRef.current = true;
        import('../../src/lib/commander/registerQrFallback')
            .then((m) => m.prewarmQrDecoderOnIdle?.())
            .catch(() => {});
        return () => {
            dealerMountedRef.current = false;
            dealerCameraSessionRef.current += 1;
            if (scanIntervalRef.current) { clearTimeout(scanIntervalRef.current); scanIntervalRef.current = null; }
            if (streamRef.current) { streamRef.current.getTracks().forEach(t => t.stop()); streamRef.current = null; }
        };
    }, []);
    const [addTimeModal, setAddTimeModal] = useState(null); // { tableNumber, seatNumber, playerName }
    const [addTimeMinutes, setAddTimeMinutes] = useState('60');
    const [crossTableMoveFor, setCrossTableMoveFor] = useState(null); // { seat, player_name, tableNumber, isTourn, entryId, tournId }
    const [highHandModal, setHighHandModal] = useState(false);
    const [hhPlayerName, setHhPlayerName] = useState('');
    const [hhDescription, setHhDescription] = useState('');
    const [hhBusy, setHhBusy] = useState(false);
    const [trayBusy, setTrayBusy] = useState('');
    const videoRef = useRef(null);
    const streamRef = useRef(null);
    const scanIntervalRef = useRef(null);
    const seatScanIntervalRef = useRef(null);
    // 2026-08-19: synchronous single-submit guards.
    // detector.detect() is async and the scan interval fires every 300ms
    // regardless, so clearInterval() stops future ticks but CANNOT cancel a
    // detect() already in flight. A second detection resolving after the
    // scanner closed would call the handler again with the same card -
    // double-seating the player and deducting their time balance twice.
    // These are refs, not state: a ref flips synchronously, so a rapid
    // double-tap or a duplicate frame cannot slip through the window before
    // React re-renders and disables the button.
    const seatSubmitRef = useRef(false);
    const dealerScanSubmitRef = useRef(false);
    const unseatSubmitRef = useRef(false);
    // Live countdown tick - tracks when API data was last fetched
    const lastFetchAt = useRef(Date.now());
    const tableRead = useRef(0);
    const [tickCounter, setTickCounter] = useState(0);
    // Tablet assignment & fleet controls
    const [showAssignPanel, setShowAssignPanel] = useState(false);
    const [showReadinessModal, setShowReadinessModal] = useState(false);
    const [showPairingQrSheet, setShowPairingQrSheet] = useState(false);
    const [quickPairMode, setQuickPairMode] = useState(null); // null | 'pick' | 'qr'
    const [claimingTable, setClaimingTable] = useState(null);
    const [powerModeBusy, setPowerModeBusy] = useState('');
    const [runnerRequestsByTable, setRunnerRequestsByTable] = useState({});
    const [runnerActionId, setRunnerActionId] = useState(null);
    const [displayStatus, setDisplayStatus] = useState(null);
    const [registryError, setRegistryError] = useState(false);
    const background = useTabletBackground(venueId);
    const [showBackgrounds, setShowBackgrounds] = useState(false);
    const [canUnpair, setCanUnpair] = useState(false);
    const [canManageFleet, setCanManageFleet] = useState(false);
    const [copiedTable, setCopiedTable] = useState(null);
    const [pingTimestamps, setPingTimestamps] = useState({});
    const [pingingTable, setPingingTable] = useState(null);
    // Floor-to-table silent directives (Wave 3)
    const [activeDirectives, setActiveDirectives] = useState([]);
    const [directiveModalTarget, setDirectiveModalTarget] = useState(null); // null | 'all' | tableNumber
    const [sendingDirective, setSendingDirective] = useState(false);
    const [dismissingDirectiveId, setDismissingDirectiveId] = useState(null);
    // Tablet lock mode
    const [tableLock, setTableLock] = useState(null);
    const lockedTable = tableLock?.table_number;
    const fullscreenTable = resolveTabletSelection(tables, tableLock || selectedTable, venueId);
    const [showPinModal, setShowPinModal] = useState(false);
    const [duplicateTabActive, setDuplicateTabActive] = useState(false);
    const [showIpadPwaHint, setShowIpadPwaHint] = useState(false);
    const [resyncingFleet, setResyncingFleet] = useState(false);
    const [idleScreenSaverActive, setIdleScreenSaverActive] = useState(false);
    const [fleetToolsTab, setFleetToolsTab] = useState(null); // null | 'roll_call' | 'activity' | 'ipad_kiosk'
    const [dimLevel, setDimLevel] = useState(100);
    const [portraitWarning, setPortraitWarning] = useState(false);
    const [offlineQueueCount, setOfflineQueueCount] = useState(0);
    const [offlineQueueDrawerOpen, setOfflineQueueDrawerOpen] = useState(false);
    const [offlineQueueItems, setOfflineQueueItems] = useState([]);
    const [retryingOfflineQueue, setRetryingOfflineQueue] = useState(false);
    const [unclockedDealerPrompt, setUnclockedDealerPrompt] = useState(null);
    const [clockingInDealer, setClockingInDealer] = useState(false);
    const [outgoingNextFlash, setOutgoingNextFlash] = useState(null);
    const [assetTags, setAssetTags] = useState({});
    const [dimSchedule, setDimSchedule] = useState(null);
    const [nfcReady, setNfcReady] = useState(false);
    const tabGuardRef = useRef(null);
    const prevChargingByTableRef = useRef({});
    const batterySamplesByTableRef = useRef({});
    const outgoingFlashTimerRef = useRef(null);
    const lastScheduledDimRef = useRef(null);
    const showOutgoingNextFlash = useCallback((dealerName, nextLabel) => {
        if (outgoingFlashTimerRef.current) clearTimeout(outgoingFlashTimerRef.current);
        setOutgoingNextFlash({ dealerName, nextLabel });
        outgoingFlashTimerRef.current = setTimeout(() => {
            outgoingFlashTimerRef.current = null;
            setOutgoingNextFlash(null);
        }, 5000);
    }, []);
    useEffect(() => () => {
        if (outgoingFlashTimerRef.current) clearTimeout(outgoingFlashTimerRef.current);
    }, []);
    const [pinValue, setPinValue] = useState('');
    const [pinError, setPinError] = useState('');
    const [pinLoading, setPinLoading] = useState(false);
    const unlockRead = useRef(0);
    useEffect(() => {
        if (!showPinModal) {
            unlockRead.current++;
            setPinLoading(false);
        }
    }, [showPinModal]);
    // Player interactions (fullscreen mode)
    const [showPlayerMenu, setShowPlayerMenu] = useState(null); // { number, taken, tableNumber }
    const playerPress = useTabletPlayerPress(JSON.stringify([venueId, fullscreenTable?.id, fullscreenTable?.table_number]));
    const [playerActionLoading, setPlayerActionLoading] = useState(false);
    const [toast, setToast] = useState(null);

  // ── Toast auto-dismiss ──
  useEffect(() => {
    if (!toast) return;
    const ms = toast.moveSlip ? 10000 : 4000;
    const t = setTimeout(() => setToast(null), ms);
    return () => clearTimeout(t);
  }, [toast]);
    const [seatScanner, setSeatScanner] = useState(null); // { tableNumber, seatNumber }
    const seatScannerVideoRef = useRef(null);
    const seatScannerStreamRef = useRef(null);
    const scannerGenRef = useRef(0);
    const seatScannerTimeoutRef = useRef(null);
    const handleSeatScanRef = useRef(null);
    // What the seat scan window shows: the camera's own state, the last refusal
    // and whether a scan is being checked. All of it stays inside the window.
    const [seatCamera, setSeatCamera] = useState({ state: 'starting', message: '' });
    const seatCameraFailedRef = useRef(false);
    const [seatScanError, setSeatScanError] = useState('');
    const [seatScanBusy, setSeatScanBusy] = useState(false);
    const seatScanSessionRef = useRef(0);
    // A refused card still held to the camera must not resubmit itself.
    const seatRefusedCodeRef = useRef({ code: '', lastSeen: 0 });
    const [movingPlayer, setMovingPlayer] = useState(null); // { seat, player_name, tableNumber }
    // Shot Clock (tournament per-hand decision timer)
    const [shotClockCollapsed, setShotClockCollapsed] = useState(false);
    // Call Floor state
    const [callFloorSending, setCallFloorSending] = useState(false);
    const [callFloorStatus, setCallFloorStatus] = useState(null);
    const [callFloorId, setCallFloorId] = useState(null);
    // A dispatcher may claim or close this call from a different screen.
    const syncCall = useCallback(async signal => {
        if (!venueId || !callFloorId) return;
        try {
            const json = await commanderFetchJSON(`/api/commander/floor-calls?id=${encodeURIComponent(callFloorId)}&venue_id=${encodeURIComponent(venueId)}&status=pending,acknowledged,en_route,resolved,cancelled`, { signal });
            if (signal?.aborted || !json.success || !Array.isArray(json.data)) return;
            const call = asArray(json.data).find(row => String(row.id) === String(callFloorId));
            if (!call || ['resolved', 'cancelled'].includes(call.status)) {
                setCallFloorStatus(null);
                setCallFloorId(null);
            } else {
                setCallFloorStatus(call.status);
            }
        } catch (err) {
            if (!signal?.aborted) console.warn('[table-tablets] floor call status unavailable', err?.message);
        }
    }, [venueId, callFloorId]);

    useEffect(() => {
        if (!callFloorId) return;
        const controller = new AbortController();
        const refresh = () => { if (!document.hidden) syncCall(controller.signal); };
        refresh();
        const poll = setInterval(refresh, 15000);
        return () => { controller.abort(); clearInterval(poll); };
    }, [callFloorId, syncCall]);

    // Tournament Clock overlay - SAFEGUARD: lockedTournamentId is the ONLY source
    // for the iframe URL. It is captured at button-click time and validated as a UUID.
    // This ensures the clock display can NEVER show a different tournament.
    const [showTournamentClock, setShowTournamentClock] = useState(false);
    const [lockedTournamentId, setLockedTournamentId] = useState(null);
    // Chip count input
    const [chipCountInput, setChipCountInput] = useState(null);
    // Tournament Director consequences the floor must see (auto-break, alternate seated)
    const [tournamentNotice, setTournamentNotice] = useState(null); // { title, lines: [] }
    const [lastBustedEntry, setLastBustedEntry] = useState(null); // { tournament_id, entry_id, player_name }
    const [restoreConfirm, setRestoreConfirm] = useState(null); // 409 PAYOUT_RECORDED confirm-then-force

    useEffect(() => {
        try {
            const staff = getStaffSession();
            if (!staff) { router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e)); return; }
            const parsed = JSON.parse(staff);
            setVenueId(parsed.venue_id);
            setCanUnpair(['owner', 'manager', 'admin'].includes(parsed.role));
            setCanManageFleet(['owner', 'manager', 'admin', 'dualrate', 'floor'].includes(parsed.role));
            if (parsed.venue_name) setVenueName(parsed.venue_name);
            try {
                const saved = JSON.parse(localStorage.getItem('tablet_locked_table') || 'null');
                setTableLock(saved?.table_number && String(saved.venue_id) === String(parsed.venue_id) ? saved : null);
            } catch { setTableLock(null); }
        } catch { router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e)); }
    }, [router]);

    const openedLink = useRef(null);
    useEffect(() => {
        const id = router.query.tableId;
        if (!id || !venueId || loading || loadError || lockedTable) return;
        // Needs Attention links straight to the Tablet Assignment row instead.
        if (router.query.panel === 'tablets') return;
        const key = `${venueId}:${id}`;
        if (openedLink.current === key) return;
        openedLink.current = key;
        const table = tables.find(t => String(t.id) === String(id) && (!t.venue_id || String(t.venue_id) === String(venueId)));
        if (table) setFullscreenTable(table);
        else setToast({ type: 'error', text: 'Table Is Unavailable In This Room' });
    }, [router.query.tableId, router.query.panel, venueId, loading, loadError, lockedTable, tables]);

    useEffect(() => {
        if (!loading && !lockedTable && selectedTable && !fullscreenTable) {
            setFullscreenTable(null);
            setToast({ type: 'error', text: 'Table Is Unavailable In This Room' });
        }
    }, [loading, lockedTable, selectedTable, fullscreenTable]);

    // SAFEGUARD: When fullscreen table changes, ALWAYS close the tournament clock overlay
    // and clear the locked tournament ID. Also auto-close if the table's tournament_id
    // no longer matches what was locked (e.g., table was reassigned to a different tournament).
    const prevTableNumRef = useRef(null);
    const prevTournamentRef = useRef(null);
    useEffect(() => {
        if (!fullscreenTable) {
            setShowTournamentClock(false);
            setLockedTournamentId(null);
            prevTableNumRef.current = null;
            prevTournamentRef.current = null;
            // Full reset when closing fullscreen
            setCallFloorStatus(null);
            setCallFloorId(null);
            setShotClockCollapsed(false);
            setShowPlayerMenu(null);
            setMovingPlayer(null);
            setChipCountInput(null);
        } else {
            if (lockedTournamentId && fullscreenTable.tournament_id !== lockedTournamentId) {
                setShowTournamentClock(false);
                setLockedTournamentId(null);
            }
            // Only reset interactive state when SWITCHING tables (not during data refresh)
            const currentNum = fullscreenTable.table_number || fullscreenTable.number;
            if (prevTableNumRef.current !== null && (prevTableNumRef.current !== currentNum
                || prevTournamentRef.current !== fullscreenTable.tournament_id)) {
                setCallFloorStatus(null);
                setCallFloorId(null);
                setShotClockCollapsed(false);
                setShowPlayerMenu(null);
                setMovingPlayer(null);
                setChipCountInput(null);
            }
            prevTableNumRef.current = currentNum;
            prevTournamentRef.current = fullscreenTable.tournament_id;
        }
    }, [fullscreenTable, lockedTournamentId]);

    const isTableScreenActive = Boolean(lockedTable || fullscreenTable);
    // The table is a dark surface even when the staff dashboard follows the
    // light theme. Keep the iPad status area in sync through focus and theme
    // changes, without changing the staff member's saved theme.
    useEffect(() => {
        if (!isTableScreenActive) return;
        const root = document.documentElement;
        const tint = document.querySelector('meta[name="theme-color"]');
        root.setAttribute('data-tablet-fullscreen', '');
        let restoreTint = tint?.content;
        const dark = '#040D18';
        const keepTableTint = () => {
            if (!tint || tint.content === dark) return;
            restoreTint = tint.content;
            tint.content = dark;
        };
        keepTableTint();
        const observer = new MutationObserver(keepTableTint);
        if (tint) observer.observe(tint, { attributes: true, attributeFilter: ['content'] });
        return () => {
            observer.disconnect();
            root.removeAttribute('data-tablet-fullscreen');
            if (tint) tint.content = root.dataset.sdTheme === 'dark' ? dark : restoreTint;
        };
    }, [isTableScreenActive]);

    // ── Body scroll lock when fullscreen is active ──
    // Prevents iOS rubber-band overscroll from revealing the page underneath
    useEffect(() => {
        if (!isTableScreenActive) return;
        const orig = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        // Also prevent touch-move on body to stop pull-to-refresh / overscroll on tablets
        const preventTouchMove = (e) => {
            // Allow scrolling inside specific scrollable containers
            if (e.target.closest('[data-scrollable]')) return;
            e.preventDefault();
        };
        document.body.addEventListener('touchmove', preventTouchMove, { passive: false });
        // Set overscroll-behavior on html+body for full coverage
        document.documentElement.style.overscrollBehavior = 'none';
        document.body.style.overscrollBehavior = 'none';
        return () => {
            document.body.style.overflow = orig;
            document.body.removeEventListener('touchmove', preventTouchMove);
            document.documentElement.style.overscrollBehavior = '';
            document.body.style.overscrollBehavior = '';
        };
    }, [isTableScreenActive]);

    // ── Cleanup camera streams on unmount - prevents tablet camera resource leaks ──
    const dealerCloseTimerRef = useRef(null);
    const handleDealerScanRef = useRef(null);
    useEffect(() => {
        return () => {
            scannerGenRef.current += 1;
            if (dealerCloseTimerRef.current) { clearTimeout(dealerCloseTimerRef.current); dealerCloseTimerRef.current = null; }
            if (seatScannerTimeoutRef.current) { clearTimeout(seatScannerTimeoutRef.current); seatScannerTimeoutRef.current = null; }
            if (streamRef.current) {
                streamRef.current.getTracks().forEach((t) => { try { t.onended = null; } catch { /* ignore */ } try { t.stop(); } catch { /* ignore */ } });
                streamRef.current = null;
            }
            if (seatScannerStreamRef.current) {
                seatScannerStreamRef.current.getTracks().forEach((t) => { try { t.onended = null; } catch { /* ignore */ } try { t.stop(); } catch { /* ignore */ } });
                seatScannerStreamRef.current = null;
            }
            if (scanIntervalRef.current) { clearTimeout(scanIntervalRef.current); scanIntervalRef.current = null; }
            if (typeof seatScanIntervalRef !== 'undefined' && seatScanIntervalRef?.current) { clearTimeout(seatScanIntervalRef.current); seatScanIntervalRef.current = null; }
        };
    }, []);

    // Browser back/navigation prevention + kiosk lock marker when locked
    useEffect(() => {
        if (typeof document !== 'undefined') {
            if (lockedTable) {
                document.documentElement.dataset.tabletKioskLocked = '1';
            } else {
                delete document.documentElement.dataset.tabletKioskLocked;
            }
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new Event('commander:tablet-lock-change'));
            }
        }
        if (!lockedTable) return undefined;
        try {
            if (typeof window !== 'undefined' && window.location?.search && window.history?.replaceState) {
                window.history.replaceState(null, '', window.location.pathname);
            }
        } catch { /* ignore history API errors */ }
        const handleBeforeUnload = (e) => { e.preventDefault(); e.returnValue = ''; };
        const handlePopState = () => { window.history.pushState(null, '', window.location.href); };
        window.addEventListener('beforeunload', handleBeforeUnload);
        window.addEventListener('popstate', handlePopState);
        window.history.pushState(null, '', window.location.href);
        return () => {
            window.removeEventListener('beforeunload', handleBeforeUnload);
            window.removeEventListener('popstate', handlePopState);
            if (typeof document !== 'undefined') {
                delete document.documentElement.dataset.tabletKioskLocked;
            }
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new Event('commander:tablet-lock-change'));
            }
        };
    }, [lockedTable]);

    const applyLocalTableLock = useCallback((tableNumber, pairingMeta = null) => {
        const matched = tables.find((t) => Number(t.table_number ?? t.number) === Number(tableNumber)) || fullscreenTable;
        const lock = {
            table_number: Number(tableNumber),
            venue_id: venueId,
            id: matched?.id ?? fullscreenTable?.id ?? null,
            ...(pairingMeta?.pairing_id ? { pairing_id: pairingMeta.pairing_id } : {}),
            ...(pairingMeta?.device_id ? { device_id: pairingMeta.device_id } : {}),
        };
        try {
            localStorage.setItem('tablet_locked_table', JSON.stringify(lock));
            setTableLock(lock);
            if (matched) setFullscreenTable(matched);
            requestTabletFullscreen().catch(() => {});
            return true;
        } catch {
            setToast({ type: 'error', text: 'Could Not Lock Tablet' });
            return false;
        }
    }, [tables, fullscreenTable, venueId]);

    const openTableFullscreen = useCallback((table) => {
        requestTabletFullscreen().catch(() => {});
        setFullscreenTable(table);
    }, []);

    // Keep paired tablet marked Online in the Fleet Registry while locked
    useEffect(() => {
        if (!lockedTable || !venueId) return undefined;
        const sendHeartbeat = async () => {
            if (typeof document !== 'undefined' && document.hidden) return;
            const token = getDeviceCredential(venueId, lockedTable);
            if (!token) return;
            try {
                const res = await fetch('/api/commander/dealer/device-token', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        [DEVICE_CREDENTIAL_HEADER]: token,
                    },
                    body: JSON.stringify({
                        action: 'heartbeat',
                        table_number: Number(lockedTable),
                        telemetry: collectTabletTelemetry({ syncMode: 'live', wakeLock: true }),
                    }),
                });
                if (res.status === 401) {
                    const j = await res.json().catch(() => null);
                    const code = j?.error?.code;
                    if (code === 'DEVICE_CREDENTIAL_REVOKED' || code === 'DEVICE_CREDENTIAL_INVALID') {
                        clearDeviceCredential(venueId, lockedTable);
                    }
                }
            } catch { /* non-fatal periodic heartbeat */ }
        };
        sendHeartbeat();
        const timer = setInterval(sendHeartbeat, 45000);
        return () => clearInterval(timer);
    }, [lockedTable, venueId]);

    const onUnlockCleanupRef = useRef(null);
    const onUnlockCleanup = (verifiedManagerStaff) => {
        onUnlockCleanupRef.current?.(verifiedManagerStaff);
    };

    // Unlock with PIN
    const handleUnlockAttempt = async () => {
        if (!pinValue || pinValue.length !== 4) { setPinError('Enter Your 4-Digit PIN'); return; }
        const attempt = ++unlockRead.current;
        setPinLoading(true);
        setPinError('');
        try {
            const res = await commanderFetch('/api/commander/staff/verify-pin', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin_code: pinValue, venue_id: venueId }) });
            const json = await parseApiResponse(res);
            if (attempt !== unlockRead.current) return;
            if (json.success && apiData(json).valid === true && String(apiData(json).staff?.venue_id) === String(venueId)) {
                const role = apiData(json).staff.role;
                if (role === 'owner' || role === 'manager' || role === 'admin') {
                    try {
                        localStorage.removeItem('tablet_locked_table');
                    } catch {
                        setPinError('Could Not Unlock Tablet');
                        setPinLoading(false);
                        return;
                    }
                    playSuccess();
                    if (typeof triggerTabletScanFeedback === 'function') triggerTabletScanFeedback('success');
                    setTableLock(null);
                    setFullscreenTable(null);
                    setShowPinModal(false);
                    setPinValue('');
                    if (typeof onUnlockCleanup === 'function') onUnlockCleanup(apiData(json).staff);
                } else {
                    if (typeof triggerTabletScanFeedback === 'function') triggerTabletScanFeedback('error');
                    setPinError('Owner, Manager, Or Admin PIN Required');
                }
            } else {
                if (typeof triggerTabletScanFeedback === 'function') triggerTabletScanFeedback('error');
                setPinError(apiError(json, 'Invalid PIN'));
            }
        } catch {
            if (attempt !== unlockRead.current) return;
            if (typeof triggerTabletScanFeedback === 'function') triggerTabletScanFeedback('error');
            setPinError('Network Error - Try Again');
        }
        setPinLoading(false);
    };

    const fetchAll = useCallback(async (signal) => {
        if (!venueId) return;
        const readId = ++tableRead.current;
        const validSignal = signal instanceof AbortSignal ? signal : undefined;
        const headers = { };
        const reqOpts = validSignal ? { headers, signal: validSignal } : { headers };

        // Fetch tables - API already joins commander_games + commander_table_seats
        try {
            const json = await commanderFetchJSON(`/api/commander/tables?venue_id=${venueId}`, reqOpts);
            if (validSignal?.aborted || tableRead.current !== readId) return;
            if (json?.success && (Array.isArray(json.data) || Array.isArray(apiData(json).tables))) {
                const payload = apiData(json);
                let snapshotAt = Date.now();
                let tablesArr = Array.isArray(json.data) ? json.data : asArray(payload.tables);

                // For active tables, fetch sessions to get time_remaining for countdown clocks
                const activeTbls = tablesArr.filter(t => t.status === 'in_use');
                if (activeTbls.length > 0) {
                    const sessionsByTable = {};
                    const tournamentEntriesByTable = {};

                    // Separate cash tables and tournament tables
                    const cashTbls = activeTbls.filter(t => !isTournamentTable(t));
                    const tournTbls = activeTbls.filter(t => isTournamentTable(t));

                    // OPTIMIZED: Single batch call instead of N+1 per-table calls
                    const cashTableNums = cashTbls.map(t => t.table_number || t.number);
                    if (cashTableNums.length > 0) {
                        try {
                            const batchRes = await commanderFetch(`/api/commander/dealer/sessions-batch?tables=${cashTableNums.join(',')}&venue_id=${venueId}&include_untimed=1`, reqOpts);
                            if (!batchRes.ok) throw new Error(`Request Failed (${batchRes.status})`);
                            const batchJson = await readJson(batchRes);
                            if (validSignal?.aborted || tableRead.current !== readId) return;
                            if (batchJson?.success) {
                                snapshotAt = Date.now();
                                Object.entries(apiData(batchJson)).forEach(([tNum, sessions]) => {
                                    if (Array.isArray(sessions)) sessionsByTable[parseInt(tNum)] = sessions;
                                });
                            }
                        } catch (e) {
                            if (e?.name === 'AbortError') throw e;
                            console.warn("[table-tablets.js]", e);
                        }
                    }

                    // Fetch tournament entries - one floor-view call per unique tournament_id
                    const uniqueTournaments = [...new Set(tournTbls.map(t => t.tournament_id).filter(Boolean))];
                    await Promise.all(uniqueTournaments.map(async (tid) => {
                        try {
                            // Payload split: this screen reads the tournament
                            // header, the room stats and the per-table seat
                            // lists. It never touches the entry list, the
                            // clock, the alternates or the eliminated feed.
                            const fRes = await commanderFetch(
                                `/api/commander/tournaments/${tid}/floor-view?include=tournament,tables,stats`,
                                reqOpts
                            );
                            if (!fRes.ok) throw new Error(`Request Failed (${fRes.status})`);
                            const fJson = await readJson(fRes);
                            if (validSignal?.aborted || tableRead.current !== readId) return;
                            const fPayload = apiData(fJson);
                            if (fJson?.success && Array.isArray(fPayload.tables)) {
                                const hydratedTournament = fPayload.tournament
                                    ? {
                                        ...fPayload.tournament,
                                        wave8_telemetry: fPayload?.wave8_telemetry || fPayload.tournament?.wave8_telemetry || null,
                                    }
                                    : (fPayload?.wave8_telemetry ? { wave8_telemetry: fPayload.wave8_telemetry } : fPayload.tournament);
                                fPayload.tables.forEach(ft => {
                                    if (!Array.isArray(ft?.players)) return;
                                    tournamentEntriesByTable[`${tid}:${ft.table_number}`] = {
                                        tournament_id: tid,
                                        tournament: hydratedTournament,
                                        wave8_telemetry: fPayload?.wave8_telemetry || null,
                                        stats: fPayload.stats,
                                        players: ft.players || [] };
                                });
                            }
                        } catch (e) {
                            if (e?.name === 'AbortError') throw e;
                            console.warn("[table-tablets.js]", e);
                        }
                    }));
                    if (validSignal?.aborted || tableRead.current !== readId) return;

                    // Merge session data for cash tables
                    tablesArr = tablesArr.map(t => {
                        const tNum = t.table_number || t.number;

                        // Tournament table - merge entry data (preserving verification status & chip counts)
                        if (isTournamentTable(t) && tournamentEntriesByTable[`${t.tournament_id}:${tNum}`]) {
                            const tData = tournamentEntriesByTable[`${t.tournament_id}:${tNum}`];
                            return {
                                ...t,
                                _tournamentData: tData.tournament,
                                _tournamentStats: tData.stats,
                                seats: tData.players.map(p => {
                                    const entryStatus = p.status || 'active';
                                    const verified = typeof p.verified === 'boolean'
                                        ? p.verified
                                        : (Boolean(p.verified_at) || entryStatus === 'active');
                                    const pendingVerification = typeof p.pending_verification === 'boolean'
                                        ? p.pending_verification
                                        : (!verified || entryStatus === 'registered' || entryStatus === 'seated');
                                    return {
                                        seat_number: p.seat_number,
                                        player_name: p.player_name,
                                        avatar_url: p.avatar_url,
                                        entry_id: p.entry_id,
                                        tournament_id: tData.tournament_id,
                                        current_chips: p.current_chips,
                                        rebuy_count: p.rebuy_count || 0,
                                        addon_taken: p.addon_taken || false,
                                        status: entryStatus,
                                        verified,
                                        verified_at: p.verified_at || null,
                                        pending_verification: pendingVerification,
                                        incoming_move: Boolean(p.incoming_move || p.metadata?.incoming_move),
                                        absent_marked: Boolean(p.absent_marked || p.is_absent || p.blinded_off || p.metadata?.absent_marked),
                                        bounties_collected: Number(p.bounties_collected ?? p.knockouts ?? 0) || 0,
                                    };
                                })
                            };
                        }

                        // A missing roster is not an empty table. Keep the floor tools
                        // available, but don't offer made-up seats for scans or moves.
                        const tableSessions = sessionsByTable[tNum];
                        if (!tableSessions) return t.status === 'in_use'
                            ? { ...t, seats: [], _seatsUnavailable: true }
                            : t;
                        return {
                            ...t,
                            seated_count: tableSessions.length,
                            seats: tableSessions.map(s => ({
                                seat_number: s.seat_number,
                                player_name: s.player_name,
                                avatar_url: s.avatar_url,
                                member_id: s.member_id,
                                membership_tier: s.membership_tier,
                                membership_status: s.membership_status,
                                membership_expires: s.membership_expires,
                                membership_required: s.membership_required,
                                membership_valid: s.membership_valid,
                                membership_check_status: s.membership_check_status,
                                has_time_clock: s.has_time_clock,
                                current_chips: s.current_chips,
                                occupancy_id: s.occupancy_id,
                                time_remaining: s.time_remaining,
                                time_balance_minutes: s.time_balance_minutes,
                                is_low: s.is_low,
                                is_critical: s.is_critical,
                                is_expired: s.is_expired,
                                session_status: s.session_status || 'active',
                                missed_blinds: s.missed_blinds || 0,
                                session_id: s.session_id,
                                is_untimed_seat: Boolean(s.is_untimed_seat),
                                member_number: s.member_number,
                                status: 'occupied' }))
                        };
                    });
                }

                // Publish the seat snapshot and its time base together, only for the winning read.
                lastFetchAt.current = snapshotAt;
                setTables(tablesArr);
                setLoadError(null);
                markLoaded();
            } else {
                // After the first load a failed refresh keeps the last tables on screen.
                if (!keepLastGood()) setLoadError(apiError(json, 'Could Not Load Table Tablets'));
            }
        } catch (err) {
            if (validSignal?.aborted || tableRead.current !== readId) return;
            console.warn('Failed to fetch tables:', err);
            if (!keepLastGood()) setLoadError(err?.message || 'Could Not Load Table Tablets');
        }

        if (validSignal?.aborted || tableRead.current !== readId) return;
        setLoading(false);

        // Fetch active dealer rotations - maps table_number to dealer_name
        try {
            const rotRes = await commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}`, reqOpts);
            if (!rotRes.ok) throw new Error(`Request Failed (${rotRes.status})`);
            const rotData = await readJson(rotRes);
            if (validSignal?.aborted || tableRead.current !== readId) return;
            if (rotData?.success) {
                const rotPayload = apiData(rotData);
                const rots = asArray(rotPayload.rotations).length > 0 ? asArray(rotPayload.rotations) : asArray(rotData.data);
                const map = {};
                rots.forEach(r => {
                    if (r.table_number && !r.ended_at) {
                        map[r.table_number] = {
                            name: r.dealer_name || r.commander_dealers?.name || 'Dealer',
                            avatar_url: r.commander_dealers?.photo_url || null,
                            dealer_id: r.dealer_id || r.commander_dealers?.id || null
                        };
                    }
                });
                setDealerMap(map);
            }
        } catch (err) {
            if (err?.name !== 'AbortError') console.warn('Failed to fetch dealer rotations:', err);
        }
    }, [venueId, markLoaded, keepLastGood]);

    // Fetch tablet online status from commander_table_displays + telemetry from GET /api/commander/dealer/device-token
    const fetchDisplayStatus = useCallback(async (signal) => {
        if (!venueId) return;
        try {
            const [statusRes, tokenRes] = await Promise.allSettled([
                commanderFetchJSON(`/api/commander/displays/status?venue_id=${venueId}&kind=paired_tablets`, { signal }),
                commanderFetchJSON(`/api/commander/dealer/device-token?venue_id=${encodeURIComponent(venueId)}`, { signal }),
            ]);
            if (signal?.aborted) return;
            const statusJson = statusRes.status === 'fulfilled' ? statusRes.value : null;
            const tokenJson = tokenRes.status === 'fulfilled' ? tokenRes.value : null;
            if (!statusJson?.success && !tokenJson?.success) throw new Error('Device Status Unavailable');
            const map = {};
            if (statusJson?.success) {
                for (const device of asArray(statusJson.data)) {
                    const fromId = device.device_id?.match(/-table-(\d+)(?:-|$)/)?.[1];
                    const number = device.table_number ?? device.config?.table_number ?? fromId;
                    if (number != null && number !== '') (map[String(number)] ||= []).push(device);
                }
            }
            const tokenPayload = tokenJson?.success ? apiData(tokenJson) : null;
            const merged = tokenPayload ? mergeDeviceTokenTelemetry(map, tokenPayload) : map;
            if (tokenPayload?.asset_tags && typeof tokenPayload.asset_tags === 'object') {
                setAssetTags(tokenPayload.asset_tags);
            }
            if (tokenPayload?.dim_schedule && typeof tokenPayload.dim_schedule === 'object') {
                setDimSchedule(tokenPayload.dim_schedule);
                const scheduledLvl = computeScheduledDimLevel(tokenPayload.dim_schedule);
                if (scheduledLvl && scheduledLvl !== lastScheduledDimRef.current) {
                    lastScheduledDimRef.current = scheduledLvl;
                    setDimLevel(scheduledLvl);
                }
            }
            setRegistryError(false);
            setDisplayStatus(merged);
            return merged;
        } catch {
            if (!signal?.aborted) setRegistryError(true);
            return null;
        }
    }, [venueId]);

    // Fetch open rebuy_runner / addon_runner tickets from tablet-data for active table/modal
    const fetchTableRunnerRequests = useCallback(async (tableNumber, signal) => {
        if (!venueId || !tableNumber) return;
        try {
            const json = await commanderFetchJSON(
                `/api/commander/dealer/tablet-data?table=${encodeURIComponent(tableNumber)}&venue_id=${encodeURIComponent(venueId)}`,
                signal ? { signal } : {}
            );
            if (signal?.aborted || !json?.success) return;
            const list = asArray(apiData(json).runner_requests);
            setRunnerRequestsByTable((prev) => ({ ...prev, [tableNumber]: list }));
        } catch (err) {
            if (!signal?.aborted) console.warn('[table-tablets] runner requests fetch warning:', err?.message || err);
        }
    }, [venueId]);

    const activeModalTableNum = showPlayerMenu?.tableNumber || fullscreenTable?.table_number || fullscreenTable?.number || null;
    useEffect(() => {
        if (!venueId || !activeModalTableNum) return undefined;
        const controller = new AbortController();
        fetchTableRunnerRequests(activeModalTableNum, controller.signal);
        return () => controller.abort();
    }, [venueId, activeModalTableNum, fetchTableRunnerRequests]);

    const handleCompleteRunnerRequest = useCallback(async (requestId, tableNumber) => {
        if (!requestId || runnerActionId) return;
        setRunnerActionId(requestId);
        try {
            const res = await commanderFetch(`/api/commander/services/${encodeURIComponent(requestId)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'completed' }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json.success) {
                setRunnerRequestsByTable((prev) => ({
                    ...prev,
                    [tableNumber]: asArray(prev[tableNumber]).filter((r) => String(r.id) !== String(requestId)),
                }));
                setToast({ type: 'success', text: 'Runner Ticket Marked Complete' });
                broadcastChange('tables');
            } else {
                setToast({ type: 'error', text: apiError(json, 'Could Not Update Runner Ticket') });
            }
        } catch {
            setToast({ type: 'error', text: 'Network Error - Try Again' });
        } finally {
            setRunnerActionId(null);
        }
    }, [runnerActionId]);

    const handleFleetPowerMode = async (mode) => {
        if (!venueId || powerModeBusy) return;
        let idleTableNumbers = null;
        if (mode === 'dim') {
            idleTableNumbers = [...new Set(
                asArray(tables)
                    .filter((t) => {
                        if (!t) return false;
                        if (t.status === 'in_use') return false;
                        const hasRunningGame = asArray(t.commander_games).some((g) => g && g.status !== 'closed')
                            || Boolean(t.current_game && t.current_game.status !== 'closed');
                        return !hasRunningGame;
                    })
                    .map((t) => Number(t.table_number ?? t.number))
                    .filter((n) => Number.isInteger(n) && n > 0)
            )].sort((a, b) => a - b);
            if (idleTableNumbers.length === 0) {
                setToast({ type: 'info', text: 'No Idle Tables To Dim' });
                return;
            }
        }
        setPowerModeBusy(mode);
        const opName = `fleet-power-${mode}`;
        const opKey = floorOperationKey(venueId, opName, [venueId, mode, ...(idleTableNumbers || [])]);
        try {
            const res = await commanderFetch('/api/commander/dealer/device-token', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Idempotency-Key': opKey,
                },
                body: JSON.stringify({
                    action: 'fleet_power_mode',
                    venue_id: venueId,
                    mode,
                    ...(idleTableNumbers ? { table_numbers: idleTableNumbers, idle_only: true } : {}),
                }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json.success) {
                finishFloorOperation(venueId, opName);
                const d = apiData(json);
                const count = Number(d.count);
                if (mode === 'dim' && count === 0) {
                    setToast({ type: 'info', text: 'No Idle Tables To Dim' });
                    return;
                }
                const countSuffix = Number.isFinite(count) && count > 0 ? ` (${count} Table${count === 1 ? '' : 's'})` : '';
                setToast({
                    type: 'success',
                    text: mode === 'dim'
                        ? `Idle Tablets Dimmed${countSuffix}`
                        : `All Tablets Woken Up${countSuffix}`,
                });
                broadcastChange('tables');
                fetchDisplayStatus();
            } else {
                setToast({
                    type: 'error',
                    text: apiError(json, mode === 'dim' ? 'Could Not Dim Idle Tablets' : 'Could Not Wake Tablets'),
                });
            }
        } catch {
            setToast({ type: 'error', text: 'Network Error - Try Again' });
        } finally {
            setPowerModeBusy('');
        }
    };

    const handlePrintMoveSlip = useCallback(async (slipPayload) => {
        if (!slipPayload) return;
        try {
            const slip = formatTableMoveSlip({ ...slipPayload, venueName: receiptClubName, venueLogoUrl: receiptClubLogo });
            const res = await autoPrintReceipt(slip);
            if (res?.printed) {
                setToast({ type: 'success', text: `Move Slip Printed For ${slipPayload.playerName}` });
            } else {
                setToast({ type: 'error', text: 'Could Not Print Move Slip - Check Printer Connection' });
            }
        } catch {
            setToast({ type: 'error', text: 'Could Not Print Move Slip - Check Printer Connection' });
        }
    }, [receiptClubName, receiptClubLogo]);

    const fetchDirectives = useCallback(async (signal) => {
        if (!venueId) return null;
        try {
            const json = await commanderFetchJSON(`/api/commander/floor/directives?venue_id=${encodeURIComponent(venueId)}`, { signal });
            if (signal?.aborted) return null;
            if (!json?.success) return null;
            const list = asArray(apiData(json).active);
            setActiveDirectives(list);
            return list;
        } catch (err) {
            if (!signal?.aborted) console.warn('[table-tablets] directives fetch warning:', err?.message || err);
            return null;
        }
    }, [venueId]);

    // Wave 3: Reconcile interrupted mid-action Wi-Fi writes automatically on reconnect
    const writeRecovery = useFloorWriteRecovery({
        onReconcile: async (pending) => {
            const meta = pending?.meta || {};
            const [, freshDisplays, freshDirectives, readinessDetails] = await Promise.all([
                fetchAll(),
                fetchDisplayStatus(),
                fetchDirectives(),
                meta.kind === 'ping_tablet'
                    ? commanderFetchJSON('/api/commander/floor/readiness-check')
                        .then((j) => (j?.success !== false ? asArray(apiData(j)?.tablets?.details) : null))
                        .catch(() => null)
                    : Promise.resolve(null),
            ]);
            const result = reconcileFleetWrite(pending, { freshDisplays, freshDirectives, readinessDetails });
            if (result.confirmed && meta.kind === 'ping_tablet' && result.ping_requested_at) {
                setPingTimestamps((prev) => ({ ...prev, [meta.tableNumber]: result.ping_requested_at }));
            }
            return result;
        },
    });

    // Tablet Assignment opens on its own for a ?tableId= link and whenever a
    // paired tablet on an open table has stopped checking in (the same rule
    // as the Needs Attention feed). It opens once; a collapse is respected.
    const tabletAttention = useMemo(() => {
        if (!displayStatus || !tables.length) return [];
        const feed = floorFeeds.find(f => f.key === 'tablets');
        try {
            return floorAttentionRows(feed, { devices: Object.values(displayStatus).flat(), tables }, false, Date.now());
        } catch { return []; }
    }, [displayStatus, tables]);
    const focusTableQueryNum = router.query.table != null && String(router.query.table).trim() !== ''
        ? Number(router.query.table)
        : null;
    const focusTableId = useMemo(() => {
        if (router.query.tableId) return String(router.query.tableId);
        if (Number.isInteger(focusTableQueryNum) && focusTableQueryNum > 0) {
            const matched = tables.find((t) => Number(t.table_number ?? t.number) === focusTableQueryNum);
            if (matched?.id) return String(matched.id);
            return `table-num-${focusTableQueryNum}`;
        }
        return null;
    }, [router.query.tableId, focusTableQueryNum, tables]);
    const autoOpened = useRef(false);
    useEffect(() => {
        if (autoOpened.current || loading) return;
        if (focusTableId || tabletAttention.length) {
            autoOpened.current = true;
            setShowAssignPanel(true);
        }
    }, [focusTableId, tabletAttention.length, loading]);
    const scrolledTo = useRef(null);
    useEffect(() => {
        if (!showAssignPanel || !focusTableId || scrolledTo.current === focusTableId) return;
        const row = typeof document !== 'undefined' && document.getElementById('tablet-row-' + focusTableId);
        if (!row) return;
        scrolledTo.current = focusTableId;
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, [showAssignPanel, focusTableId, tables]);

    useEffect(() => {
        if (!venueId) return;
        const controller = new AbortController();
        fetchAll(controller.signal);
        setDisplayStatus(null);
        fetchDisplayStatus(controller.signal);
        fetchDirectives(controller.signal);
        const statusPoll = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchDisplayStatus(controller.signal);
            fetchDirectives(controller.signal);
        }, 30000);
        return () => {
            controller.abort();
            clearInterval(statusPoll);
        };
    }, [venueId, fetchAll, fetchDisplayStatus, fetchDirectives]);

    // Fleet revocation, ping, directive, and reassignment actions (Wave 2 & Wave 3)
    const unpairAllTablets = async () => {
        const opKey = floorOperationKey(venueId, 'unpair-all-tablets', [venueId]);
        try {
            const res = await commanderFetch('/api/commander/dealer/device-token', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': opKey },
                body: JSON.stringify({ unpair_all: true, venue_id: venueId }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json?.success && apiData(json).unpaired === true) {
                finishFloorOperation(venueId, 'unpair-all-tablets');
                writeRecovery.clear();
                setToast({ type: 'success', text: 'All Devices Unpaired' });
                await fetchDisplayStatus();
            } else {
                setToast({ type: 'error', text: apiError(json, 'Could Not Unpair Tablets') });
            }
        } catch (err) {
            if (isNetworkInterruptionError(err)) {
                writeRecovery.recordInterrupted({
                    actionLabel: 'Unpair All Devices',
                    operationKey: opKey,
                    meta: { kind: 'unpair_all' },
                });
            }
            setToast({ type: 'error', text: 'Network Error - Try Again' });
        }
    };

    const revokeDeviceTablet = async (deviceId, tableNumber, pairingLabel) => {
        const opKey = floorOperationKey(venueId, `revoke-device-${tableNumber}`, [deviceId]);
        try {
            const res = await commanderFetch('/api/commander/dealer/device-token', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': opKey },
                body: JSON.stringify({ device_id: deviceId, table_number: tableNumber, venue_id: venueId }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json?.success && apiData(json).revoked === true && apiData(json).scope === 'device') {
                finishFloorOperation(venueId, `revoke-device-${tableNumber}`);
                writeRecovery.clear();
                setToast({
                    type: 'success',
                    text: pairingLabel
                        ? `Tablet ${pairingLabel} Revoked At Table ${tableNumber}`
                        : `Tablet Revoked At Table ${tableNumber}`,
                });
                await fetchDisplayStatus();
            } else {
                setToast({ type: 'error', text: apiError(json, 'Could Not Revoke Tablet') });
            }
        } catch (err) {
            if (isNetworkInterruptionError(err)) {
                writeRecovery.recordInterrupted({
                    actionLabel: `Revoke Table ${tableNumber} Tablet`,
                    operationKey: opKey,
                    meta: { kind: 'revoke_device', deviceId, tableNumber, pairingLabel },
                });
            }
            setToast({ type: 'error', text: 'Network Error - Try Again' });
        }
    };

    const revokeTableTablets = async (tableNumber) => {
        const opKey = floorOperationKey(venueId, `revoke-table-${tableNumber}`, [tableNumber]);
        try {
            const res = await commanderFetch('/api/commander/dealer/device-token', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': opKey },
                body: JSON.stringify({ table_number: tableNumber, venue_id: venueId }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json?.success && apiData(json).revoked === true && apiData(json).scope === 'table' && Number(apiData(json).table_number) === Number(tableNumber)) {
                finishFloorOperation(venueId, `revoke-table-${tableNumber}`);
                writeRecovery.clear();
                setToast({ type: 'success', text: `Table ${tableNumber} Tablets Revoked` });
                await fetchDisplayStatus();
            } else {
                setToast({ type: 'error', text: apiError(json, 'Could Not Revoke Table Tablets') });
            }
        } catch (err) {
            if (isNetworkInterruptionError(err)) {
                writeRecovery.recordInterrupted({
                    actionLabel: `Revoke Table ${tableNumber} Tablets`,
                    operationKey: opKey,
                    meta: { kind: 'revoke_table', tableNumber },
                });
            }
            setToast({ type: 'error', text: 'Network Error - Try Again' });
        }
    };

    const pingTableTablet = async (tableNumber, deviceId = null) => {
        setPingingTable(tableNumber);
        const startedAt = Date.now();
        const opKey = floorOperationKey(venueId, `ping-table-${tableNumber}`, [tableNumber, deviceId]);
        try {
            const res = await commanderFetch('/api/commander/dealer/device-token', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': opKey },
                body: JSON.stringify({ action: 'ping', table_number: tableNumber, device_id: deviceId || undefined, venue_id: venueId }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json?.success && apiData(json).action === 'ping' && Number(apiData(json).table_number) === Number(tableNumber) && apiData(json).ping_requested_at) {
                finishFloorOperation(venueId, `ping-table-${tableNumber}`);
                writeRecovery.clear();
                const pingAt = apiData(json).ping_requested_at;
                setPingTimestamps((prev) => ({ ...prev, [tableNumber]: pingAt }));
                setToast({ type: 'success', text: `Ping Sent To Table ${tableNumber}` });
            } else {
                setToast({ type: 'error', text: apiError(json, 'Could Not Ping Tablet') });
            }
        } catch (err) {
            if (isNetworkInterruptionError(err)) {
                writeRecovery.recordInterrupted({
                    actionLabel: `Ping Table ${tableNumber} Tablet`,
                    operationKey: opKey,
                    meta: { kind: 'ping_tablet', tableNumber, deviceId, startedAt },
                });
            }
            setToast({ type: 'error', text: 'Network Error - Try Again' });
        }
        setPingingTable(null);
    };

    const reassignTableTablet = async ({ device_id, from_table, to_table }) => {
        if (Number(to_table) === Number(from_table)) {
            setToast({ type: 'error', text: 'Select A Different Destination Table' });
            return null;
        }
        const opKey = floorOperationKey(venueId, `reassign-${from_table}-${to_table}`, [device_id, to_table]);
        try {
            const res = await commanderFetch('/api/commander/dealer/device-token', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': opKey },
                body: JSON.stringify({ action: 'reassign', device_id, from_table, to_table, venue_id: venueId }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json?.success && apiData(json).action === 'reassign' && Number(apiData(json).to_table) === Number(to_table) && String(apiData(json).venue_id) === String(venueId)) {
                finishFloorOperation(venueId, `reassign-${from_table}-${to_table}`);
                writeRecovery.clear();
                const d = apiData(json);
                const destTable = Number(d.to_table ?? to_table);
                const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
                const normalizeUrl = (u) => {
                    const clean = String(u || '').trim();
                    if (!clean) return '';
                    return clean.startsWith('/') && origin ? `${origin}${clean}` : clean;
                };
                let pairingUrl = normalizeUrl(d.pairing_url || d.qr_url);
                let pairingCode = String(d.pairing_code || '').trim();
                let expiresAt = d.pairing_expires_at || (pairingCode ? d.expires_at : null) || null;
                if (!pairingUrl && destTable > 0) {
                    try {
                        const pairRes = await commanderFetch('/api/commander/dealer/device-token', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                action: 'fleet_pairing_sheet',
                                venue_id: venueId,
                                table_numbers: [destTable],
                            }),
                        });
                        const pairJson = await parseApiResponse(pairRes);
                        if (pairRes.ok && pairJson?.success) {
                            const pd = apiData(pairJson);
                            const firstItem = asArray(pd.items)[0] || asArray(pd.tables)[0] || null;
                            if (firstItem) {
                                pairingCode = String(firstItem.pairing_code || '').trim();
                                pairingUrl = normalizeUrl(firstItem.pairing_url || firstItem.qr_url)
                                    || (pairingCode
                                        ? `${origin}/commander/tablet/${destTable}?venue=${encodeURIComponent(venueId || '')}&pair=${encodeURIComponent(pairingCode)}`
                                        : '');
                                expiresAt = firstItem.expires_at || pd.expires_at || expiresAt;
                            }
                        }
                    } catch { /* best-effort QR mint fallback */ }
                }
                if (!pairingUrl && pairingCode && destTable > 0) {
                    pairingUrl = `${origin}/commander/tablet/${destTable}?venue=${encodeURIComponent(venueId || '')}&pair=${encodeURIComponent(pairingCode)}`;
                }
                setToast({ type: 'success', text: `Tablet Reassigned From Table ${from_table} To Table ${destTable}` });
                await fetchDisplayStatus();
                return {
                    ok: true,
                    from_table: Number(d.from_table ?? from_table),
                    to_table: destTable,
                    pairing_url: pairingUrl,
                    pairing_code: pairingCode,
                    pairing_id: d.pairing_id || null,
                    token: d.token || null,
                    expires_at: expiresAt || new Date(Date.now() + 15 * 60 * 1000).toISOString(),
                };
            }
            setToast({ type: 'error', text: apiError(json, 'Could Not Reassign Tablet') });
            return null;
        } catch (err) {
            if (isNetworkInterruptionError(err)) {
                writeRecovery.recordInterrupted({
                    actionLabel: `Reassign Table ${from_table} To Table ${to_table}`,
                    operationKey: opKey,
                    meta: { kind: 'reassign_tablet', payload: { device_id, from_table, to_table } },
                });
            }
            setToast({ type: 'error', text: 'Network Error - Try Again' });
            return null;
        }
    };

    const sendFloorDirective = async (payload) => {
        if (!venueId || sendingDirective) return false;
        setSendingDirective(true);
        const opKey = floorOperationKey(venueId, 'send-directive', [payload?.target_tables, payload?.message]);
        try {
            const res = await commanderFetch('/api/commander/floor/directives', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': opKey },
                body: JSON.stringify({ ...payload, venue_id: venueId }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json.success) {
                finishFloorOperation(venueId, 'send-directive');
                writeRecovery.clear();
                setActiveDirectives(asArray(apiData(json).active));
                setToast({
                    type: 'success',
                    text: payload.target_tables === 'all'
                        ? 'Directive Sent To All Active Tables'
                        : `Directive Sent To Table ${asArray(payload.target_tables).join(', ')}`,
                });
                broadcastChange('tables');
                return true;
            }
            const msg = json?.error && typeof json.error === 'object' ? json.error.message : json?.error;
            setToast({ type: 'error', text: msg || 'Could Not Send Directive' });
            return false;
        } catch (err) {
            if (isNetworkInterruptionError(err)) {
                writeRecovery.recordInterrupted({
                    actionLabel: 'Send Floor Directive',
                    operationKey: opKey,
                    meta: { kind: 'send_directive', payload },
                });
            }
            setToast({ type: 'error', text: 'Network Error - Try Again' });
            return false;
        } finally {
            setSendingDirective(false);
        }
    };

    const dismissFloorDirective = async (directiveId) => {
        if (!venueId || !directiveId || dismissingDirectiveId === directiveId) return;
        setDismissingDirectiveId(directiveId);
        const opKey = floorOperationKey(venueId, `dismiss-directive-${directiveId}`, [directiveId]);
        try {
            const res = await commanderFetch('/api/commander/floor/directives', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': opKey },
                body: JSON.stringify({ action: 'dismiss', directive_id: directiveId, venue_id: venueId }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json.success) {
                finishFloorOperation(venueId, `dismiss-directive-${directiveId}`);
                writeRecovery.clear();
                setActiveDirectives(asArray(apiData(json).active));
                setToast({ type: 'success', text: 'Floor Directive Dismissed' });
                broadcastChange('tables');
            } else {
                const msg = json?.error && typeof json.error === 'object' ? json.error.message : json?.error;
                setToast({ type: 'error', text: msg || 'Could Not Dismiss Directive' });
            }
        } catch (err) {
            if (isNetworkInterruptionError(err)) {
                writeRecovery.recordInterrupted({
                    actionLabel: 'Dismiss Floor Directive',
                    operationKey: opKey,
                    meta: { kind: 'dismiss_directive', directiveId },
                });
            }
            setToast({ type: 'error', text: 'Network Error - Try Again' });
        } finally {
            setDismissingDirectiveId(null);
        }
    };

    const retryInterruptedWrite = async (entry) => {
        const meta = entry?.meta || {};
        if (meta.kind === 'send_directive' && meta.payload) {
            await sendFloorDirective(meta.payload);
        } else if (meta.kind === 'dismiss_directive' && meta.directiveId) {
            await dismissFloorDirective(meta.directiveId);
        } else if (meta.kind === 'ping_tablet') {
            await pingTableTablet(meta.tableNumber, meta.deviceId);
        } else if (meta.kind === 'revoke_device') {
            await revokeDeviceTablet(meta.deviceId, meta.tableNumber, meta.pairingLabel);
        } else if (meta.kind === 'revoke_table') {
            await revokeTableTablets(meta.tableNumber);
        } else if (meta.kind === 'reassign_tablet' && meta.payload) {
            await reassignTableTablet(meta.payload);
        } else if (meta.kind === 'unpair_all') {
            await unpairAllTablets();
        } else {
            await writeRecovery.reconcileNow();
        }
    };

    const copyTabletUrl = async (tableNum) => {
        const url = `${window.location.origin}/commander/tablet/${tableNum}${venueId ? `?venue=${venueId}` : ''}`;
        try {
            await navigator.clipboard.writeText(url);
            setCopiedTable(tableNum);
            setTimeout(() => setCopiedTable(null), 2000);
        } catch {
            setToast({ type: 'error', text: 'Could Not Copy The Link. Open The Tablet Preview And Copy Its Address.' });
        }
    };

    // Commander Data Bus - instant cross-tab sync for tables, games, dealers,
    // plus the fallback poll that used to be a fixed 30s setInterval here.
    // 'tournaments' joins the entity list so a level advance or a status
    // change still reaches this screen over the channel once the poll has
    // backed off. fastMs is the old 30s, so an unproven channel behaves
    // exactly as it did before.
    useCommanderSync(venueId, () => { fetchAll(); fetchDisplayStatus(); fetchDirectives(); }, {
        entities: ['tables', 'games', 'dealers', 'tournaments'],
        poll: { fastMs: 30000, slowMs: 180000 }
    });

    // Cross-device Broadcast sync so cage registrations & seat verifications appear immediately
    useEffect(() => {
        if (!venueId || !supabase || typeof supabase.channel !== 'function') return undefined;
        let channel = null;
        try {
            channel = supabase
                .channel(`commander-table-sync-${venueId}`)
                .on('broadcast', { event: 'table_sync' }, (msg) => {
                    const payload = msg?.payload || {};
                    if (payload?.reason === 'fleet_sleep') {
                        if (tableLock?.table_number) setIdleScreenSaverActive(true);
                        return;
                    }
                    if (payload?.reason === 'fleet_wake') {
                        setIdleScreenSaverActive(false);
                        return;
                    }
                    if (payload?.reason === 'dim_schedule_updated') {
                        lastScheduledDimRef.current = null;
                        fetchDisplayStatus();
                        return;
                    }
                    if (payload?.reason === 'fleet_resync') {
                        const targetTbl = Number(payload?.table_number || 0);
                        const myLockedNum = Number(tableLock?.table_number || 0);
                        if (!targetTbl || !myLockedNum || targetTbl === myLockedNum) {
                            if (payload?.reload_idle === true && myLockedNum && fullscreenTable) {
                                const seatsNow = asArray(fullscreenTable.seats).filter((s) => s && (s.player_name || s.member_id || s.player_id)).length;
                                const gameNow = getTableGame(fullscreenTable);
                                if (seatsNow === 0 && (!gameNow || gameNow.status === 'closed') && typeof window !== 'undefined') {
                                    window.location.reload();
                                    return;
                                }
                            }
                            fetchAll();
                            fetchDisplayStatus();
                            fetchDirectives();
                        }
                        return;
                    }
                    fetchAll();
                })
                .subscribe();
        } catch (err) {
            console.warn('[table-tablets] table_sync broadcast subscription warning:', err?.message || err);
        }
        return () => {
            if (channel && typeof supabase.removeChannel === 'function') {
                try { supabase.removeChannel(channel); } catch { /* ignore cleanup error */ }
            }
        };
    }, [venueId, fetchAll, fetchDisplayStatus, fetchDirectives, tableLock]);

    // Duplicate-tab guard + iPadOS Add-To-Home-Screen hint detection + local glare dimmer + orientation guard
    useEffect(() => {
        setShowIpadPwaHint(shouldShowIpadPwaInstallHint());
        setDimLevel(readTabletDimLevel());
        const guard = createTabletTabGuard({
            onDuplicateChange: (isDup) => setDuplicateTabActive(Boolean(isDup)),
        });
        tabGuardRef.current = guard;
        const syncOrientation = () => {
            if (typeof window === 'undefined') return;
            const isNarrowPortrait = window.innerHeight > window.innerWidth && window.innerWidth < 1024;
            setPortraitWarning(Boolean(isNarrowPortrait));
        };
        syncOrientation();
        window.addEventListener('resize', syncOrientation);
        window.addEventListener('orientationchange', syncOrientation);
        return () => {
            guard.destroy();
            tabGuardRef.current = null;
            window.removeEventListener('resize', syncOrientation);
            window.removeEventListener('orientationchange', syncOrientation);
        };
    }, []);

    // Track offline action queue count for visible indicator on locked kiosk view
    useEffect(() => {
        if (!venueId || typeof window === 'undefined') { setOfflineQueueCount(0); return undefined; }
        const syncCount = () => {
            try {
                const list = listPendingActions(venueId);
                setOfflineQueueCount(Array.isArray(list) ? list.length : 0);
            } catch {
                setOfflineQueueCount(0);
            }
        };
        syncCount();
        const timer = setInterval(syncCount, 8000);
        window.addEventListener('online', syncCount);
        window.addEventListener('offline', syncCount);
        return () => {
            clearInterval(timer);
            window.removeEventListener('online', syncCount);
            window.removeEventListener('offline', syncCount);
        };
    }, [venueId]);

    // Memoized modal callbacks so 1-second timer ticks never reset modal effects
    const closeReadinessModal = useCallback(() => setShowReadinessModal(false), []);
    const closeDirectiveModal = useCallback(() => setDirectiveModalTarget(null), []);
    const closePairingQrSheet = useCallback(() => setShowPairingQrSheet(false), []);
    const closeQuickPairModal = useCallback(() => setQuickPairMode(null), []);
    const openQrScannerModal = useCallback(() => setQuickPairMode('qr'), []);
    const refreshDisplayStatus = useCallback(() => fetchDisplayStatus(), [fetchDisplayStatus]);
    const openDirectiveForTable = useCallback((tNum) => setDirectiveModalTarget(tNum), []);

    // One-tap open-table claim: atomically verifies table is open, pairs this device,
    // enters native fullscreen, and immediately PIN-locks this tablet to that table.
    const claimTableForThisDevice = useCallback(async (tableNumber) => {
        const parsedNum = Number(tableNumber);
        if (!venueId || !Number.isInteger(parsedNum) || parsedNum < 1) return false;
        setClaimingTable(parsedNum);
        try {
            const existingToken = getDeviceCredential(venueId, parsedNum);
            const prevTableNum = Number(tableLock?.table_number || 0);
            const prevToken = (prevTableNum > 0 && prevTableNum !== parsedNum)
                ? getDeviceCredential(venueId, prevTableNum)
                : '';
            const headers = { 'Content-Type': 'application/json' };
            if (existingToken) headers[DEVICE_CREDENTIAL_HEADER] = existingToken;
            if (prevToken) headers['x-previous-device-credential'] = prevToken;
            const res = await commanderFetch('/api/commander/dealer/device-token', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    action: 'claim_table',
                    table_number: parsedNum,
                    venue_id: venueId,
                }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json.success) {
                const payload = apiData(json);
                if (prevToken && prevTableNum > 0 && prevTableNum !== parsedNum) {
                    clearDeviceCredential(venueId, prevTableNum);
                }
                const mintedToken = String(payload?.token || payload?.device_token || '').trim();
                if (mintedToken) {
                    storeDeviceCredential(venueId, mintedToken, payload?.expires_at || null, parsedNum);
                }
                applyLocalTableLock(parsedNum, {
                    pairing_id: payload?.pairing_id || null,
                    device_id: payload?.device_id || null,
                });
                setQuickPairMode(null);
                setShowAssignPanel(false);
                playSuccess();
                setToast({ type: 'success', text: `This Device Is Now Locked To Table ${parsedNum}` });
                fetchDisplayStatus();
                return true;
            }
            setToast({
                type: 'error',
                text: apiError(json, `Could Not Assign This Device To Table ${parsedNum}`),
            });
            fetchDisplayStatus();
            return false;
        } catch {
            setToast({ type: 'error', text: 'Network Error Assigning Tablet - Try Again' });
            return false;
        } finally {
            setClaimingTable(null);
        }
    }, [venueId, applyLocalTableLock, fetchDisplayStatus]);

    // In-app Pairing QR scan: redeems signed 15-minute pairing code exclusively for this tablet,
    // enters fullscreen, and immediately PIN-locks to that table without leaving the web app.
    const redeemQrPairingForThisDevice = useCallback(async ({ tableNumber, pairingCode, scannedVenueId } = {}) => {
        const parsedNum = Number(tableNumber);
        if (!pairingCode || !Number.isInteger(parsedNum) || parsedNum < 1) return false;
        setClaimingTable(parsedNum);
        try {
            const targetVenue = venueId || scannedVenueId || undefined;
            const existingToken = targetVenue ? getDeviceCredential(targetVenue, parsedNum) : '';
            const headers = { 'Content-Type': 'application/json' };
            if (existingToken) headers[DEVICE_CREDENTIAL_HEADER] = existingToken;
            const res = await fetch('/api/commander/dealer/device-token', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    action: 'redeem_pairing_code',
                    pairing_code: pairingCode,
                    table_number: parsedNum,
                    exclusive: true,
                    ...(targetVenue ? { venue_id: targetVenue } : {}),
                }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json.success) {
                const payload = apiData(json);
                const mintedToken = String(payload?.device_token || payload?.token || payload?.credential || '').trim();
                const resolvedVenue = payload?.venue_id || targetVenue;
                if (mintedToken && resolvedVenue) {
                    storeDeviceCredential(resolvedVenue, mintedToken, payload?.expires_at || null, parsedNum);
                }
                applyLocalTableLock(parsedNum, {
                    pairing_id: payload?.pairing_id || null,
                    device_id: payload?.device_id || null,
                });
                setQuickPairMode(null);
                setShowAssignPanel(false);
                playSuccess();
                setToast({ type: 'success', text: `Tablet Paired & Locked To Table ${parsedNum}` });
                fetchDisplayStatus();
                return true;
            }
            setToast({
                type: 'error',
                text: apiError(json, `Could Not Pair Table ${parsedNum}`),
            });
            fetchDisplayStatus();
            return false;
        } catch {
            setToast({ type: 'error', text: 'Network Error Pairing Tablet - Try Again' });
            return false;
        } finally {
            setClaimingTable(null);
        }
    }, [venueId, applyLocalTableLock, fetchDisplayStatus]);

    // Lock from inside FullscreenTableChrome: claim exclusively on server & PIN-lock
    const lockToTable = useCallback((tableNumber) => {
        claimTableForThisDevice(tableNumber);
    }, [claimTableForThisDevice]);

    // Unlock with Manager Badge Scan (USB/Bluetooth QR wedge while Unlock modal is open)
    const handleBadgeUnlock = useCallback(async (qrCode) => {
        const cleanCode = String(qrCode || '').trim();
        if (!cleanCode || !venueId) return;
        const attempt = ++unlockRead.current;
        setPinLoading(true);
        setPinError('');
        try {
            const res = await commanderFetch('/api/commander/staff/verify-pin', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ qr_code: cleanCode, venue_id: venueId, purpose: 'unlock_tablet' }),
            });
            const json = await parseApiResponse(res);
            if (attempt !== unlockRead.current) return;
            if (json.success && apiData(json).valid === true && String(apiData(json).staff?.venue_id) === String(venueId)) {
                const role = apiData(json).staff.role;
                if (role === 'owner' || role === 'manager' || role === 'admin') {
                    try {
                        localStorage.removeItem('tablet_locked_table');
                    } catch {
                        triggerTabletScanFeedback('error');
                        setPinError('Could Not Unlock Tablet');
                        setPinLoading(false);
                        return;
                    }
                    playSuccess();
                    triggerTabletScanFeedback('success');
                    setTableLock(null);
                    setFullscreenTable(null);
                    setShowPinModal(false);
                    setPinValue('');
                    if (typeof onUnlockCleanup === 'function') onUnlockCleanup(apiData(json).staff);
                } else {
                    triggerTabletScanFeedback('error');
                    setPinError('Owner, Manager, Or Admin Badge Required');
                }
            } else {
                triggerTabletScanFeedback('error');
                setPinError(apiError(json, 'Invalid Manager Badge'));
            }
        } catch {
            if (attempt !== unlockRead.current) return;
            triggerTabletScanFeedback('error');
            setPinError('Network Error - Try Again');
        }
        setPinLoading(false);
    }, [venueId]);

    // Manager 1-tap takeover of a dead/offline (>5 min) tablet position
    const takeoverOfflineTable = useCallback(async (tableNumber) => {
        const parsedNum = Number(tableNumber);
        if (!venueId || !Number.isInteger(parsedNum) || parsedNum < 1) return false;
        setClaimingTable(parsedNum);
        try {
            const res = await commanderFetch('/api/commander/dealer/device-token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'takeover_offline',
                    table_number: parsedNum,
                    venue_id: venueId,
                }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json.success) {
                const payload = apiData(json);
                const mintedToken = String(payload?.token || payload?.device_token || '').trim();
                if (mintedToken) {
                    storeDeviceCredential(venueId, mintedToken, payload?.expires_at || null, parsedNum);
                }
                applyLocalTableLock(parsedNum, {
                    pairing_id: payload?.pairing_id || null,
                    device_id: payload?.device_id || null,
                });
                setQuickPairMode(null);
                setShowAssignPanel(false);
                playSuccess();
                setToast({ type: 'success', text: `Took Over Offline Table ${parsedNum} And Locked This Device` });
                fetchDisplayStatus();
                return true;
            }
            setToast({
                type: 'error',
                text: apiError(json, `Could Not Take Over Table ${parsedNum}`),
            });
            fetchDisplayStatus();
            return false;
        } catch {
            setToast({ type: 'error', text: 'Network Error Taking Over Offline Table' });
            return false;
        } finally {
            setClaimingTable(null);
        }
    }, [venueId, applyLocalTableLock, fetchDisplayStatus]);

    // Manager 1-tap replacement of an active/broken tablet (no 5-minute offline wait)
    const replaceActiveTable = useCallback(async (tableNumber) => {
        const parsedNum = Number(tableNumber);
        if (!venueId || !Number.isInteger(parsedNum) || parsedNum < 1) return false;
        setClaimingTable(parsedNum);
        try {
            const res = await commanderFetch('/api/commander/dealer/device-token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'replace_active',
                    table_number: parsedNum,
                    venue_id: venueId,
                }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json.success) {
                const payload = apiData(json);
                const mintedToken = String(payload?.token || payload?.device_token || '').trim();
                if (mintedToken) {
                    storeDeviceCredential(venueId, mintedToken, payload?.expires_at || null, parsedNum);
                }
                applyLocalTableLock(parsedNum, {
                    pairing_id: payload?.pairing_id || null,
                    device_id: payload?.device_id || null,
                });
                setQuickPairMode(null);
                setShowAssignPanel(false);
                playSuccess();
                setToast({ type: 'success', text: `Replaced Active Table ${parsedNum} Tablet And Locked This Device` });
                fetchDisplayStatus();
                return true;
            }
            setToast({
                type: 'error',
                text: apiError(json, `Could Not Replace Table ${parsedNum} Tablet`),
            });
            fetchDisplayStatus();
            return false;
        } catch {
            setToast({ type: 'error', text: 'Network Error Replacing Active Tablet' });
            return false;
        } finally {
            setClaimingTable(null);
        }
    }, [venueId, applyLocalTableLock, fetchDisplayStatus]);

    // Manager 1-tap remote fleet refresh across all paired tablets via Realtime
    const handleResyncFleet = useCallback(async (tableNumber = null, { reloadIdle = false } = {}) => {
        if (!venueId || resyncingFleet) return;
        setResyncingFleet(true);
        try {
            const res = await commanderFetch('/api/commander/dealer/device-token', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'resync_fleet',
                    venue_id: venueId,
                    ...(tableNumber ? { table_number: Number(tableNumber) } : {}),
                    ...(reloadIdle ? { reload_idle: true } : {}),
                }),
            });
            const json = await parseApiResponse(res);
            if (res.ok && json.success) {
                setToast({
                    type: 'success',
                    text: reloadIdle
                        ? 'Update Signal Sent To All Idle Tablets'
                        : tableNumber
                            ? `Re-Sync Sent To Table ${tableNumber} Tablet`
                            : 'Re-Sync Sent To All Paired Tablets',
                });
                fetchAll();
                fetchDisplayStatus();
            } else {
                setToast({ type: 'error', text: apiError(json, 'Could Not Re-Sync Tablets') });
            }
        } catch {
            setToast({ type: 'error', text: 'Network Error Sending Fleet Re-Sync' });
        } finally {
            setResyncingFleet(false);
        }
    }, [venueId, resyncingFleet, fetchAll, fetchDisplayStatus]);

    // Release this device's pairing when a manager unlocks the tablet with their PIN.
    // Retries server DELETE before clearing local credential so a transient Wi-Fi blip
    // cannot orphan the table as Taken for 30 days.
    onUnlockCleanupRef.current = (verifiedManagerStaff) => {
        const prevLock = tableLock;
        exitTabletFullscreen().catch(() => {});
        if (!prevLock?.table_number || !venueId) return;
        const unlockedTable = Number(prevLock.table_number);
        const revokeBody = prevLock.device_id
            ? { device_id: prevLock.device_id, table_number: unlockedTable, venue_id: venueId }
            : prevLock.pairing_id
                ? { device_id: prevLock.pairing_id, table_number: unlockedTable, venue_id: venueId }
                : null;
        if (revokeBody) {
            const headers = { 'Content-Type': 'application/json' };
            if (verifiedManagerStaff?.sig) {
                headers['x-staff-session'] = JSON.stringify(verifiedManagerStaff);
            }
            const attemptRevoke = async (attemptsLeft) => {
                try {
                    const res = await commanderFetch('/api/commander/dealer/device-token', {
                        method: 'DELETE',
                        headers,
                        body: JSON.stringify(revokeBody),
                    });
                    if (res.ok) {
                        clearDeviceCredential(venueId, unlockedTable);
                        fetchDisplayStatus();
                        return;
                    }
                } catch { /* retry below */ }
                if (attemptsLeft > 0) {
                    setTimeout(() => { attemptRevoke(attemptsLeft - 1); }, 800);
                } else {
                    setToast({ type: 'error', text: `Table ${unlockedTable} Unlocked Locally - Tap Unpair If Still Marked Taken` });
                    fetchDisplayStatus();
                }
            };
            attemptRevoke(2);
        } else {
            clearDeviceCredential(venueId, unlockedTable);
            fetchDisplayStatus();
        }
    };

    // 1-second tick for live countdown display.
    // 2026-08-19: the tick now pauses while the page is hidden (tablet screen off
    // or app backgrounded). This component is ~2,000 lines with no memoisation, so
    // every tick re-renders the entire table grid; on a tablet left running for a
    // whole shift that burned CPU and battery animating a display nobody could see.
    // Nothing is lost on resume - adjustTime() recomputes every countdown from
    // lastFetchAt, and we force one immediate tick when the screen comes back.
    useEffect(() => {
        let tick = null;
        const start = () => { if (tick == null) tick = setInterval(() => setTickCounter(c => c + 1), 1000); };
        const stop = () => { if (tick != null) { clearInterval(tick); tick = null; } };
        const onVisibility = () => {
            if (typeof document !== 'undefined' && document.hidden) { stop(); }
            else {
                setTickCounter(c => c + 1);
                start();
                // Silent state & device-status refresh when waking from iPad sleep
                fetchAll();
                fetchDisplayStatus();
            }
        };
        if (typeof document === 'undefined' || !document.hidden) start();
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
        return () => {
            stop();
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
        };
    }, []);

    // 2026-08-19: hold a screen Wake Lock for the length of the shift.
    // A dealer tablet must stay readable at the table - seat timers, the floor-call
    // button and the scan flow are useless behind a sleeping screen, and a dealer
    // having to wake and unlock the device mid-hand is a real operational cost.
    // The lock is released by the browser whenever the page is hidden, so it is
    // re-acquired on visibilitychange. Wrapped in try/catch and feature-detected:
    // on a browser without the API (or if the request is refused) this is a no-op
    // and the tablet behaves exactly as it does today.
    useEffect(() => {
        if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
        let sentinel = null;
        let cancelled = false;
        const acquire = async () => {
            try {
                if (typeof document !== 'undefined' && document.hidden) return;
                if (sentinel) return;
                sentinel = await navigator.wakeLock.request('screen');
                if (cancelled) { try { await sentinel.release(); } catch (e) { /* ignore */ } sentinel = null; return; }
                sentinel.addEventListener('release', () => { sentinel = null; });
            } catch (e) {
                // Refused (battery saver, permissions policy, unsupported) - non-fatal.
                console.warn('[table-tablets] wake lock unavailable:', e?.message || e);
            }
        };
        const onVisibility = () => { if (typeof document !== 'undefined' && !document.hidden) acquire(); };
        acquire();
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
        return () => {
            cancelled = true;
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
            if (sentinel) { try { sentinel.release(); } catch (e) { /* ignore */ } sentinel = null; }
        };
    }, []);

    // 2026-08-19: refetch the grid the moment connectivity returns.
    // CommanderLayout already owns the *visual* offline state - it listens for
    // online/offline and renders the *You are offline* banner - so this
    // deliberately does NOT toast, which would give the dealer two
    // notifications for one event. What the layout does not do is recover the
    // data: previously a Wi-Fi drop left the grid showing seats and countdowns
    // from before the outage, with no refresh until the next 30s poll happened
    // to land. A dealer could unseat a player, or read a seat as open, from a
    // stale grid. This closes that window by refreshing immediately on
    // reconnect.
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const onOnline = () => {
            if (!venueId) return;
            try {
                fetchAll();
                fetchDisplayStatus();
                fetchDirectives();
            } catch (e) { console.warn('[table-tablets] reconnect refresh failed:', e?.message || e); }
        };
        window.addEventListener('online', onOnline);
        return () => window.removeEventListener('online', onOnline);
    }, [venueId, fetchAll, fetchDisplayStatus, fetchDirectives]);

    // Compute adjusted time_remaining accounting for seconds elapsed since last API fetch
    const adjustTime = useCallback((apiTimeRemaining) => {
        if (apiTimeRemaining == null) return null;
        const elapsed = Math.floor((Date.now() - lastFetchAt.current) / 1000);
        return Math.max(0, apiTimeRemaining - elapsed);
    }, [tickCounter]); // eslint-disable-line react-hooks/exhaustive-deps

    // Helper: get game + player info from table data.
    // 2026-08-19: wrapped in useCallback so their identity is stable across
    // renders - otherwise anything downstream that depends on them is
    // invalidated on every tick.
    const getTableGame = useCallback((table) => {
        const games = Array.isArray(table.commander_games) ? table.commander_games : [];
        return games.find(g => g && g.status !== 'closed') || null;
    }, []);

    const getSeatedCount = useCallback((table) => {
        if (table._seatsUnavailable) return '?';
        const actuallySeated = asArray(table.seats).length;
        const isTourn = isTournamentTable(table);
        // A headcount cannot locate a player. Use it only for the summary when
        // a seat list is unavailable, never for an interactive seat.
        const gamePlayers = table.seated_count ?? getTableGame(table)?.current_players ?? 0;
        if (!isTourn && gamePlayers > actuallySeated) return gamePlayers;
        return actuallySeated;
    }, [getTableGame]);

    // 2026-08-19: these four derived lists previously ran three .filter() passes
    // and a spread on EVERY render - including each 1-second countdown tick, and
    // every keystroke in an unrelated input. Beyond the wasted work, they handed
    // back a brand-new array identity each time, which defeats memoisation for
    // anything consuming them. They only change when `tables` changes, so they
    // are memoised on that.
    const activeCashTables = useMemo(
        () => tables.filter(t => t.status === 'in_use' && !isTournamentTable(t)),
        [tables]);
    const activeTournamentTables = useMemo(
        () => tables.filter(t => t.status === 'in_use' && isTournamentTable(t)),
        [tables]);
    const activeTables = useMemo(
        () => [...activeCashTables, ...activeTournamentTables],
        [activeCashTables, activeTournamentTables]);
    const idleTables = useMemo(
        () => tables.filter(t => t.status !== 'in_use'),
        [tables]);

    const pendingDirectivesByTable = useMemo(() => {
        const counts = {};
        for (const t of tables) {
            const tNum = Number(t.table_number || t.number);
            if (!Number.isInteger(tNum) || tNum < 1) continue;
            const pending = activeDirectives.filter((dir) => {
                if (!dir || dir.status === 'dismissed') return false;
                const targeted = dir.target_tables === 'all'
                    || (Array.isArray(dir.target_tables) && dir.target_tables.map(Number).includes(tNum));
                if (!targeted) return false;
                return !(dir.acks && dir.acks[String(tNum)]);
            });
            if (pending.length > 0) counts[tNum] = pending.length;
        }
        return counts;
    }, [tables, activeDirectives]);

    const totalPendingDirectiveAcks = useMemo(
        () => Object.values(pendingDirectivesByTable).reduce((sum, n) => sum + n, 0),
        [pendingDirectivesByTable]
    );

    // Dealer scan functions
    const clearDealerCloseTimer = () => {
        if (dealerCloseTimerRef.current) {
            clearTimeout(dealerCloseTimerRef.current);
            dealerCloseTimerRef.current = null;
        }
    };

    const openDealerScan = (tableNumber) => {
        clearDealerCloseTimer();
        setScanningTable(tableNumber);
        setScanResult(null);
        setScanError('');
        setManualDealerCode('');
    };

    const closeDealerScan = () => {
        clearDealerCloseTimer();
        stopDealerCamera();
        setScanningTable(null);
        setScanResult(null);
        setScanError('');
        setManualDealerCode('');
    };

    const startDealerCamera = async (preferredFacing) => {
        const targetFacing = typeof preferredFacing === 'string' && preferredFacing ? preferredFacing : dealerCameraFacing;
        stopDealerCamera();
        const sessionId = ++dealerCameraSessionRef.current;
        dealerScanSubmitRef.current = false; // fresh scan session
        setScanError('');
        setDealerCameraPaused(false);
        setDealerTorchOn(false);
        setDealerTorchSupported(false);
        try {
            const stream = await acquireTabletCameraStream(targetFacing);
            if (!dealerMountedRef.current || !dealerModalOpenRef.current || dealerCameraSessionRef.current !== sessionId) {
                try { stream.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
                return;
            }
            streamRef.current = stream;

            const videoTrack = stream.getVideoTracks?.()[0];
            if (videoTrack) {
                videoTrack.onended = () => {
                    if (dealerMountedRef.current && dealerModalOpenRef.current && streamRef.current === stream) {
                        setDealerCameraPaused(true);
                    }
                };
                const caps = typeof videoTrack.getCapabilities === 'function' ? videoTrack.getCapabilities() : null;
                setDealerTorchSupported(Boolean(caps && caps.torch));
            }

            // Load cross-browser QR decoder (native BarcodeDetector + lazy zxing-wasm fallback for iPad Safari)
            let decodeQrFromSource = null;
            try {
                const [{ ensureQrFallbackInstalled }, qrMod] = await Promise.all([
                    import('../../src/lib/commander/registerQrFallback'),
                    import('../../src/lib/commander/qrDecode'),
                ]);
                if (!dealerMountedRef.current || !dealerModalOpenRef.current || dealerCameraSessionRef.current !== sessionId) {
                    try { stream.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
                    if (streamRef.current === stream) streamRef.current = null;
                    return;
                }
                ensureQrFallbackInstalled();
                decodeQrFromSource = qrMod.decodeQrFromSource;
            } catch {
                if (dealerMountedRef.current && dealerCameraSessionRef.current === sessionId) {
                    setScanError('Camera QR Auto-Detect Is Unsupported On This Browser. Enter Employee Code Or QR Manually Below.');
                }
            }

            setScanCameraActive(true);

            if (typeof decodeQrFromSource === 'function') {
                const scanStartedAt = Date.now();
                const scheduleDealerDetect = () => {
                    if (!dealerMountedRef.current || !streamRef.current || dealerCameraSessionRef.current !== sessionId) return;
                    const delay = computeAdaptiveScanDelayMs(Date.now() - scanStartedAt, {
                        hidden: typeof document !== 'undefined' && document.hidden,
                    });
                    if (delay === null) {
                        scanIntervalRef.current = setTimeout(scheduleDealerDetect, 600);
                        return;
                    }
                    scanIntervalRef.current = setTimeout(async () => {
                        if (!dealerMountedRef.current || !streamRef.current || dealerCameraSessionRef.current !== sessionId) return;
                        const videoEl = videoRef.current;
                        if (!videoEl || videoEl.readyState < 2) {
                            scheduleDealerDetect();
                            return;
                        }
                        try {
                            const decoded = await decodeQrFromSource(videoEl);
                            if (!dealerMountedRef.current || !streamRef.current || dealerCameraSessionRef.current !== sessionId) return;
                            if (decoded?.ok && decoded.value) {
                                if (dealerScanSubmitRef.current) return;
                                dealerScanSubmitRef.current = true;
                                stopDealerCamera();
                                handleDealerScan(decoded.value, { fromCamera: true });
                                return;
                            }
                        } catch (e) { console.warn('[table-tablets.js]', e); }
                        scheduleDealerDetect();
                    }, delay);
                };
                scheduleDealerDetect();
            }
        } catch (err) {
            if (dealerMountedRef.current && dealerCameraSessionRef.current === sessionId) {
                setScanCameraActive(false);
                setScanError(formatCameraError(err, { manualHint: 'Enter Employee Code Or QR Manually Below.' }));
            }
        }
    };

    const toggleDealerCamera = () => {
        const nextFacing = dealerCameraFacing === 'user' ? 'environment' : 'user';
        setDealerCameraFacing(nextFacing);
        setPreferredTabletCameraFacing(nextFacing);
        if (scanCameraActive) {
            startDealerCamera(nextFacing);
        }
    };

    const toggleDealerTorch = async () => {
        const track = streamRef.current?.getVideoTracks?.()[0];
        if (!track || !dealerTorchSupported) return;
        const next = !dealerTorchOn;
        try {
            await track.applyConstraints({ advanced: [{ torch: next }] });
            setDealerTorchOn(next);
        } catch {
            setDealerTorchSupported(false);
        }
    };

    const stopDealerCamera = () => {
        dealerCameraSessionRef.current += 1;
        if (scanIntervalRef.current) { clearTimeout(scanIntervalRef.current); scanIntervalRef.current = null; }
        if (streamRef.current) {
            streamRef.current.getTracks().forEach((t) => {
                try { t.onended = null; } catch { /* ignore */ }
                try { t.stop(); } catch { /* ignore */ }
            });
            streamRef.current = null;
        }
        if (videoRef.current) {
            try { videoRef.current.srcObject = null; } catch { /* ignore */ }
        }
        setDealerTorchOn(false);
        setDealerTorchSupported(false);
        setDealerCameraPaused(false);
        setScanCameraActive(false);
    };

    const handleDealerScan = async (qrCode, opts = {}) => {
        const normalizedOpts = typeof opts === 'number'
            ? { tableNumberOverride: opts, fromCamera: true }
            : (opts && typeof opts === 'object' ? opts : {});
        const { fromCamera = false, tableNumberOverride = null, confirmReplace = false } = normalizedOpts;
        const targetTable = tableNumberOverride ?? scanningTable;
        if (!fromCamera && !confirmReplace && dealerScanSubmitRef.current) return;
        clearDealerCloseTimer();
        dealerScanSubmitRef.current = true;
        setDealerScanSubmitting(true);
        setScanError('');
        setScanResult(null);
        const payload = {
            venue_id: venueId,
            qr_code: qrCode,
            table_number: targetTable,
            guard_recent_swap: true,
            ...(confirmReplace ? { confirm_replace: true } : {}),
            scan_source: fromCamera ? 'camera_native' : 'manual_code',
        };
        try {
            const res = await commanderFetch('/api/commander/dealer/scan-in', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload) });
            const data = await parseApiResponse(res);
            if (data.success) {
                playScanTone('success');
                triggerTabletScanFeedback('success');
                const scanPayload = apiData(data);
                if (scanPayload?.clocked_in === false && scanPayload?.staff_id) {
                    setUnclockedDealerPrompt({
                        staff_id: scanPayload.staff_id,
                        dealer_name: scanPayload?.dealer?.name || scanPayload?.dealer_name || 'Dealer',
                    });
                } else {
                    setUnclockedDealerPrompt(null);
                }
                if (scanPayload?.previous_dealer_ended && scanPayload?.outgoing_next_assignment?.label) {
                    showOutgoingNextFlash(scanPayload.previous_dealer_ended, scanPayload.outgoing_next_assignment.label);
                }
                setScanResult({
                    dealer_name: data.data?.dealer?.name || data.data?.dealer_name || 'Dealer',
                    table_number: data.data?.table_number || targetTable,
                    already_active: Boolean(data.data?.already_active),
                    previous_dealer_ended: data.data?.previous_dealer_ended || null,
                    push_string_warning: data.data?.push_string_warning || null,
                    queued: false,
                });
                fetchAll();
                broadcastChange('dealers');
                broadcastChange('tables');
                dealerCloseTimerRef.current = setTimeout(() => {
                    dealerCloseTimerRef.current = null;
                    closeDealerScan();
                }, data.data?.push_string_warning ? 6000 : 4000);
            } else if (res.status === 409 && data?.code === 'RECENT_DEALER_SWAP') {
                playScanTone('error');
                triggerTabletScanFeedback('error');
                setScanError(data?.error || 'Current Dealer Just Scanned In. Confirm Replacement.');
                setScanResult({
                    recent_swap_prompt: true,
                    qr_code: qrCode,
                    table_number: targetTable,
                    current_dealer_name: data?.current_dealer_name || 'Current Dealer',
                    seconds_ago: data?.seconds_ago || 1,
                });
            } else if (res.status === 403 && data?.code === 'BADGE_REVOKED') {
                playScanTone('error');
                triggerTabletScanFeedback('error');
                setScanError('This Dealer Badge Was Revoked Or Reissued. Use The Current Printed Badge.');
            } else {
                playScanTone('error');
                triggerTabletScanFeedback('error');
                setScanError(apiError(data, 'Failed To Assign Dealer'));
            }
        } catch (err) {
            if (venueId && isNetworkWriteError(err)) {
                enqueuePendingAction(venueId, {
                    url: '/api/commander/dealer/scan-in',
                    method: 'POST',
                    body: payload,
                    label: `Dealer Scan-In Table ${targetTable}`,
                });
                playScanTone('success');
                triggerTabletScanFeedback('success');
                setScanResult({
                    dealer_name: 'Dealer Scan Queued',
                    table_number: targetTable,
                    queued: true,
                });
                dealerCloseTimerRef.current = setTimeout(() => {
                    dealerCloseTimerRef.current = null;
                    closeDealerScan();
                }, 3500);
            } else {
                playScanTone('error');
                triggerTabletScanFeedback('error');
                setScanError('Network Error');
            }
        } finally {
            dealerScanSubmitRef.current = false;
            setDealerScanSubmitting(false);
        }
    };
    handleDealerScanRef.current = handleDealerScan;

    const handleUndoDealerPush = async () => {
        if (undoingDealerPush || !venueId) return;
        clearDealerCloseTimer();
        setUndoingDealerPush(true);
        setScanError('');
        try {
            const res = await commanderFetch('/api/commander/dealers/undo-push', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ venue_id: venueId }),
            });
            const data = await parseApiResponse(res);
            if (data.success) {
                setToast({ type: 'success', text: 'Dealer Push Undone' });
                fetchAll();
                broadcastChange('dealers');
                broadcastChange('tables');
                closeDealerScan();
            } else {
                const msg = apiError(data, 'Unable To Undo Dealer Push');
                setScanError(msg);
                setToast({ type: 'error', text: msg });
            }
        } catch {
            setScanError('Network Error');
            setToast({ type: 'error', text: 'Network Error' });
        } finally {
            setUndoingDealerPush(false);
        }
    };

    // ── Table Captain Dealer Quick-Action Tray Handlers ──
    const sendTrayFloorCall = async (tableNum, reason, label) => {
        setTrayBusy(reason);
        try {
            const res = await commanderFetch('/api/commander/floor-calls', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    venue_id: venueId,
                    table_number: tableNum,
                    reason,
                    description: `${label} Requested At Table ${tableNum}`,
                    priority: reason === 'chip_fill' ? 'high' : 'normal',
                    called_by: 'dealer'
                })
            });
            const json = await parseApiResponse(res);
            if (json.success) {
                setToast({ type: 'success', text: `${label} Dispatched To Table ${tableNum}` });
                broadcastChange('floor_calls');
            } else {
                setToast({ type: 'error', text: json.error || `${label} Request Failed` });
            }
        } catch {
            setToast({ type: 'error', text: 'Network Error' });
        }
        setTrayBusy('');
    };

    const sendTrayFoodRequest = async (tableNum) => {
        setTrayBusy('food');
        try {
            const res = await commanderFetch('/api/commander/services/request', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    venue_id: venueId,
                    table_number: tableNum,
                    request_type: 'food',
                    details: { notes: `Food / Drink Service Requested At Table ${tableNum}` }
                })
            });
            const json = await parseApiResponse(res);
            if (json.success) {
                setToast({ type: 'success', text: `Food / Drink Service Called To Table ${tableNum}` });
            } else {
                setToast({ type: 'error', text: json.error || 'Service Request Failed' });
            }
        } catch {
            setToast({ type: 'error', text: 'Network Error' });
        }
        setTrayBusy('');
    };

    const submitTrayHighHand = async () => {
        if (!fullscreenTable || !hhPlayerName.trim() || !hhDescription.trim()) return;
        const tNum = fullscreenTable.table_number || fullscreenTable.number;
        setHhBusy(true);
        try {
            const res = await commanderFetch('/api/commander/high-hands', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    venue_id: venueId,
                    player_name: hhPlayerName.trim(),
                    hand_description: hhDescription.trim(),
                    table_number: tNum,
                    auto_verify: false
                })
            });
            const json = await parseApiResponse(res);
            if (res.ok && json.success !== false) {
                setToast({ type: 'success', text: `High Hand Alert Sent For Table ${tNum}` });
                broadcastChange('high_hands');
                setHighHandModal(false);
                setHhPlayerName('');
                setHhDescription('');
            } else {
                setToast({ type: 'error', text: json.error || 'High Hand Alert Failed' });
            }
        } catch {
            setToast({ type: 'error', text: 'Network Error' });
        }
        setHhBusy(false);
    };

    const openAddTimeModal = (modal) => {
        setAddTimeModal(modal ? { ...modal, seat: showPlayerMenu } : null);
    };

    const submitAddTimeModal = async () => {
        if (!addTimeModal) return;
        const mins = parseInt(addTimeMinutes, 10);
        if (!mins || isNaN(mins) || mins <= 0) {
            setToast({ type: 'error', text: 'Enter A Valid Number Of Minutes' });
            return;
        }
        const json = await callSessionAction(addTimeModal.tableNumber, addTimeModal.seatNumber, 'add_time', { minutes: mins });
        if (json.success) {
            setToast({ type: 'success', text: `Added ${mins} Min For ${apiData(json).player_name || addTimeModal.playerName}` });
            setAddTimeModal(null);
            fetchAll();
        } else {
            setToast({ type: 'error', text: json.error || 'Failed To Add Time' });
        }
    };

    const updateCashChipCount = async (menu, chipCount) => {
        const saved = await saveCashChipCount(commanderFetch, {
            venueId, tableNumber: menu.tableNumber,
            player: { ...menu.taken, seat_number: menu.number }, chipCount,
        });
        broadcastChange('tables');
        fetchAll();
        return saved;
    };

    // ── Player action handlers (for fullscreen mode) ──
    const callSessionAction = async (tableNumber, seatNumber, action, extra = {}) => {
        // These are the menu snapshots, never the current occupant at this position.
        const selected = [showPlayerMenu, movingPlayer?.seat, crossTableMoveFor?.seat, addTimeModal?.seat]
            .find((seat) => Number(seat?.tableNumber) === Number(tableNumber) && Number(seat?.number) === Number(seatNumber));
        const player = selected?.taken;
        if (!(player?.is_untimed_seat ? player.occupancy_id : player?.session_id)) {
            return { success: false, error: 'Player Changed. Reopen The Player Menu And Try Again.' };
        }
        setPlayerActionLoading(true);
        try {
            const payload = {
                ...extra, table_number: tableNumber, seat_number: seatNumber, venue_id: venueId, action,
                expected_session_id: player.is_untimed_seat ? null : player.session_id,
                expected_occupancy_id: player.is_untimed_seat ? player.occupancy_id : null,
            };
            const moveOperation = `cash-move-${tableNumber}-${seatNumber}`;
            if (action === 'move') {
                // The transaction carries the latest locked chip count, not this menu's count.
                delete payload.expected_chip_count;
                payload.request_id = floorOperationKey(venueId, moveOperation, payload);
            }
            const res = await commanderFetch('/api/commander/dealer/session-action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload) });
            const json = await parseApiResponse(res);
            if (res.ok && json.success && action === 'move') finishFloorOperation(venueId, moveOperation);
            if (json.success) broadcastChange('tables'); // <== NEW FIX: Sync player actions across floor
            setPlayerActionLoading(false);
            return json;
        } catch {
            setPlayerActionLoading(false);
            return { success: false, error: 'Network Error' };
        }
    };

    const removePlayer = async (tableNumber, seatNumber) => {
        const player = Number(showPlayerMenu?.tableNumber) === Number(tableNumber) && Number(showPlayerMenu?.number) === Number(seatNumber)
            ? showPlayerMenu.taken : null;
        if (!(player?.is_untimed_seat ? player.occupancy_id : player?.session_id)) {
            setToast({ type: 'error', text: 'Player Changed. Reopen The Player Menu And Try Again.' });
            return;
        }
        // Unseating credits unused minutes back to the member and writes a comp
        // row, so a double-tap is a real money event. setPlayerActionLoading is
        // React state and does not flip until the next render; this ref does.
        if (unseatSubmitRef.current) return;
        unseatSubmitRef.current = true;
        setPlayerActionLoading(true);
        try {
const res = await commanderFetch('/api/commander/dealer/player-unseat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    table_number: tableNumber, seat_number: seatNumber, venue_id: venueId,
                    expected_session_id: player.is_untimed_seat ? null : player.session_id,
                    expected_occupancy_id: player.is_untimed_seat ? player.occupancy_id : null,
                }) });
            const json = await parseApiResponse(res);
            if (json.success) {
                setToast({ type: 'success', text: `${apiData(json).player_name} Removed · ${apiData(json).unused_minutes_returned}m Returned` });
                setShowPlayerMenu(null);
                broadcastChange('tables');
                fetchAll();
            } else {
                setToast({ type: 'error', text: json.error || 'Failed To Remove Player' });
            }
        } catch { setToast({ type: 'error', text: 'Network Error' }); }
        unseatSubmitRef.current = false;
        setPlayerActionLoading(false);
    };

    // ── Tournament-specific actions ──
    const bustTournamentPlayer = async (tournamentId, entryId, playerName, knockout = null) => {
        setPlayerActionLoading(true);
        const headers = { 'Content-Type': 'application/json' };
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/eliminate`, {
                method: 'POST', headers,
                body: JSON.stringify(knockout || { entry_id: entryId }) });
            const json = await parseApiResponse(res);
            if (json.success) {
                // 2026-08-20 fix: eliminate answers { success, data: {...} }. These
                // four fields were read off the top level, so finish position and
                // payout never rendered, and auto_break / promoted_alternate - the
                // two things the floor MUST see - were discarded entirely.
                const d = json.data || {};
                const pos = d.finishPosition ? ` - Finished ${formatOrdinal(d.finishPosition)}` : '';
                const payout = d.payoutAmount ? ` · $${d.payoutAmount.toLocaleString()}` : '';
                setToast({ type: 'success', text: `${playerName} Eliminated${pos}${payout}` });
                setLastBustedEntry({ tournament_id: tournamentId, entry_id: entryId, player_name: playerName });
                const noticeLines = [];
                if (d.promoted_alternate) {
                    noticeLines.push(`Alternate ${d.promoted_alternate.player_name} Was Seated At Table ${d.promoted_alternate.table_number}, Seat ${d.promoted_alternate.seat_number}.`);
                }
                if (d.auto_break && d.auto_break.executed) {
                    const ab = d.auto_break;
                    const moved = Number(ab.players_moved || 0);
                    noticeLines.push(ab.print_job_id
                        ? `Table ${ab.break_table} Was Broken, ${moved.toLocaleString()} Card${moved === 1 ? '' : 's'} Queued At The Print Station.`
                        : `Table ${ab.break_table} Was Broken, ${moved.toLocaleString()} Player${moved === 1 ? '' : 's'} Moved.`);
                }
                if (noticeLines.length > 0) {
                    setTournamentNotice({ title: `${playerName} Busted Out`, lines: noticeLines });
                }
                setShowPlayerMenu(null);
                broadcastChange('tables');
                broadcastChange('tournaments');
                // If during rebuy/late-reg, notify cashier
                const menuTable = tables.find(t => t.tournament_id === tournamentId);
                const tData = menuTable?._tournamentData;
                const tStats = menuTable?._tournamentStats;
                if (tData && tStats?.late_reg_open) {
                    broadcastChange('cashier');
                    setToast({ type: 'success', text: `${playerName} Eliminated - Seat Available For Resale (Late Reg Open)` });
                } else if (tData?.allows_rebuys) {
                    const currentLevel = tData.settings?.clock_state?.currentLevel || 0;
                    const rebuyEndLevel = tData.rebuy_end_level || 99;
                    if (currentLevel <= rebuyEndLevel) {
                        broadcastChange('cashier');
                    }
                }
                fetchAll();
            } else {
                setToast({ type: 'error', text: json.error || 'Failed To Bust Player' });
            }
        } catch { setToast({ type: 'error', text: 'Network Error' }); }
        setPlayerActionLoading(false);
    };

    const rebuyTournamentPlayer = async (tournamentId, entryId, playerName) => {
        setPlayerActionLoading(true);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/entries/${entryId}/rebuy`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}) });
            const json = await parseApiResponse(res);
            if (json.success) {
                const d = json.data || {};
                setToast({ type: 'success', text: `Rebuy ${Number(d.rebuy_number || 1).toLocaleString()} For ${playerName} · ${Number(d.total_chips || 0).toLocaleString()} Chips` });
                setShowPlayerMenu(null);
                broadcastChange('tables');
                broadcastChange('tournaments');
                broadcastChange('cashier');
                fetchAll();
            } else {
                setToast({ type: 'error', text: apiError(json, 'Rebuy Failed') });
            }
        } catch { setToast({ type: 'error', text: 'Network Error' }); }
        setPlayerActionLoading(false);
    };

    const addonTournamentPlayer = async (tournamentId, entryId, playerName) => {
        setPlayerActionLoading(true);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/entries/${entryId}/addon`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}) });
            const json = await parseApiResponse(res);
            if (json.success) {
                const d = json.data || {};
                setToast({ type: 'success', text: `Add-On For ${playerName} · ${Number(d.total_chips || 0).toLocaleString()} Chips` });
                setShowPlayerMenu(null);
                broadcastChange('tables');
                broadcastChange('tournaments');
                broadcastChange('cashier');
                fetchAll();
            } else {
                setToast({ type: 'error', text: apiError(json, 'Add-On Failed') });
            }
        } catch { setToast({ type: 'error', text: 'Network Error' }); }
        setPlayerActionLoading(false);
    };

    // Undo an accidental bust. A 409 PAYOUT_RECORDED means money is already
    // recorded against the entry - confirm with the floor, then retry forced.
    // This reads the raw body instead of parseApiResponse because the decision
    // hinges on error.code, which parseApiResponse flattens to a message.
    const restoreTournamentEntry = async (tournamentId, entryId, playerName, force = false) => {
        setPlayerActionLoading(true);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/entries/${entryId}/restore`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(force ? { force: true } : {}) });
            let raw = null;
            try { raw = await res.json(); } catch (e) { /* empty or non-JSON body */ }
            const errMsg = (raw && (raw.error?.message || (typeof raw.error === 'string' ? raw.error : null))) || null;
            if (res.status === 409 && raw?.error?.code === 'PAYOUT_RECORDED' && !force) {
                setRestoreConfirm({
                    tournament_id: tournamentId,
                    entry_id: entryId,
                    player_name: playerName,
                    message: errMsg || 'A Payout Is Recorded For This Entry.' });
                setPlayerActionLoading(false);
                return;
            }
            if (!res.ok || raw?.success === false) {
                setToast({ type: 'error', text: errMsg || 'Undo Bust Failed' });
                setPlayerActionLoading(false);
                return;
            }
            setRestoreConfirm(null);
            setLastBustedEntry(null);
            setShowPlayerMenu(null);
            setTournamentNotice({
                title: `${playerName} Is Back In`,
                lines: [raw?.data?.message || 'Elimination Undone.'] });
            broadcastChange('tables');
            broadcastChange('tournaments');
            fetchAll();
        } catch { setToast({ type: 'error', text: 'Network Error' }); }
        setPlayerActionLoading(false);
    };

    const verifyTournamentPlayer = async (tournamentId, entryId, tableNum, seatNum, playerName) => {
        if (!tournamentId || !entryId) {
            setToast({ type: 'error', text: 'Missing Entry Data - Try Refreshing' });
            return false;
        }
        setPlayerActionLoading(true);
        const opName = `verify-entry-${entryId}`;
        const opKey = floorOperationKey(venueId, opName, [tournamentId, entryId, tableNum, seatNum]);
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/entries/${entryId}/verify`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Idempotency-Key': opKey,
                },
                body: JSON.stringify({
                    table_number: tableNum,
                    seat_number: seatNum,
                    method: 'dealer_tap',
                }),
            });
            const json = await parseApiResponse(res);
            if (json.success) {
                finishFloorOperation(venueId, opName);
                const payload = apiData(json);
                const verifiedAt = payload.verified_at || payload.entry?.verified_at || new Date().toISOString();
                const resolvedName = payload.player_name || payload.entry?.player_name || playerName || 'Player';
                setTables((prev) => prev.map((t) => {
                    const num = t.table_number || t.number;
                    if (Number(num) !== Number(tableNum)) return t;
                    return {
                        ...t,
                        seats: asArray(t.seats).map((s) => (
                            (s.entry_id && String(s.entry_id) === String(entryId)) || Number(s.seat_number) === Number(seatNum)
                                ? { ...s, status: 'active', verified: true, verified_at: verifiedAt, pending_verification: false }
                                : s
                        )),
                    };
                }));
                setShowPlayerMenu(null);
                playSuccess();
                setToast({ type: 'success', text: `${resolvedName} Verified Active` });
                broadcastChange('tables');
                broadcastChange('tournaments');
                fetchAll();
                return true;
            }
            setToast({ type: 'error', text: apiError(json, 'Verification Failed') });
            return false;
        } catch {
            setToast({ type: 'error', text: 'Network Error' });
            return false;
        } finally {
            setPlayerActionLoading(false);
        }
    };

    const handleVerifyFromPlayerMenu = async (menuSeat) => {
        if (!menuSeat) return;
        const menuTable = tables.find(t => (t.table_number || t.number) === menuSeat.tableNumber);
        const tournId = menuSeat.taken?.tournament_id || menuTable?.tournament_id;
        const entryId = menuSeat.taken?.entry_id;
        const pName = menuSeat.taken?.player_name || 'Player';
        await verifyTournamentPlayer(tournId, entryId, menuSeat.tableNumber, menuSeat.number, pName);
    };

    const handleMarkAbsentFromPlayerMenu = async (menuSeat) => {
        if (!menuSeat) return;
        const menuTable = tables.find(t => (t.table_number || t.number) === menuSeat.tableNumber);
        const tournId = menuSeat.taken?.tournament_id || menuTable?.tournament_id;
        const entryId = menuSeat.taken?.entry_id;
        const pName = menuSeat.taken?.player_name || 'Player';
        const tableNum = menuSeat.tableNumber;
        if (!tournId || !entryId || !tableNum) {
            setToast({ type: 'error', text: 'Missing Entry Data - Try Refreshing' });
            return false;
        }
        setPlayerActionLoading(true);
        const opName = `mark-absent-${entryId}`;
        const opKey = floorOperationKey(venueId, opName, [tournId, tableNum, entryId]);
        try {
            const res = await commanderFetch(
                `/api/commander/tournaments/${encodeURIComponent(tournId)}/tables/${encodeURIComponent(tableNum)}/verify-batch`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Idempotency-Key': opKey,
                    },
                    body: JSON.stringify({
                        verify_entry_ids: [],
                        absent_entry_ids: [entryId],
                    }),
                }
            );
            const json = await parseApiResponse(res);
            if (json.success) {
                finishFloorOperation(venueId, opName);
                setTables((prev) => prev.map((t) => {
                    const num = t.table_number || t.number;
                    if (Number(num) !== Number(tableNum)) return t;
                    return {
                        ...t,
                        seats: asArray(t.seats).map((s) => (
                            (s.entry_id && String(s.entry_id) === String(entryId)) || Number(s.seat_number) === Number(menuSeat.number)
                                ? { ...s, absent_marked: true }
                                : s
                        )),
                    };
                }));
                setShowPlayerMenu(null);
                setToast({ type: 'success', text: `${pName} Marked Absent / Blinded-Off` });
                broadcastChange('tables');
                broadcastChange('tournaments');
                fetchAll();
                return true;
            }
            setToast({ type: 'error', text: apiError(json, 'Could Not Mark Player Absent') });
            return false;
        } catch {
            setToast({ type: 'error', text: 'Network Error' });
            return false;
        } finally {
            setPlayerActionLoading(false);
        }
    };

    const moveTournamentPlayer = async (tournamentId, entryId, toTable, toSeat, playerName, fromTable, fromSeat) => {
        const parsedFromTable = Number(fromTable);
        const parsedFromSeat = Number(fromSeat);
        if (!Number.isInteger(parsedFromTable) || parsedFromTable < 1 || !Number.isInteger(parsedFromSeat) || parsedFromSeat < 1) {
            setToast({ type: 'error', text: 'Missing Source Seat Info - Refresh And Try Again' });
            return false;
        }
        setPlayerActionLoading(true);
        const headers = { 'Content-Type': 'application/json' };
        try {
            const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/move-player`, {
                method: 'POST', headers,
                body: JSON.stringify({
                    entry_id: entryId,
                    to_table: toTable,
                    to_seat: toSeat,
                    expected_seat: { table: parsedFromTable, seat: parsedFromSeat },
                }) });
            const json = await parseApiResponse(res);
            if (json.success) {
                const d = apiData(json);
                const move = d.move || json.data?.move || {};
                const moveOrder = d.move_order || json.data?.move_order || null;
                const resolvedFromTable = moveOrder?.from_table ?? move.from_table ?? parsedFromTable;
                const resolvedFromSeat = moveOrder?.from_seat ?? move.from_seat ?? parsedFromSeat;
                const resolvedToTable = moveOrder?.to_table ?? move.to_table ?? toTable;
                const resolvedToSeat = moveOrder?.to_seat ?? move.to_seat ?? toSeat;
                const srcTable = tables.find(t => t.tournament_id === tournamentId || Number(t.table_number || t.number) === Number(resolvedFromTable));
                const tournamentName = moveOrder?.tournament_name || srcTable?._tournamentData?.name || srcTable?.tournament?.name || 'Tournament';
                const resolvedPlayer = moveOrder?.player_name || move.player_name || playerName || 'Player';
                const moveSlip = moveOrder ? {
                    venueName: venueName || 'Poker Room',
                    tournamentName,
                    playerName: resolvedPlayer,
                    fromTable: resolvedFromTable,
                    fromSeat: resolvedFromSeat,
                    toTable: resolvedToTable,
                    toSeat: resolvedToSeat,
                    movedAt: moveOrder.moved_at || moveOrder.created_at || new Date().toISOString(),
                    seat_slip_reference: moveOrder.seat_slip_reference,
                } : null;
                setToast({
                    type: 'success',
                    text: `${resolvedPlayer} Moved T${resolvedFromTable}S${resolvedFromSeat} → T${resolvedToTable}S${resolvedToSeat}`,
                    ...(moveSlip ? { moveSlip } : {}),
                });
                broadcastChange('tables');
                broadcastChange('tournaments');
                fetchAll();
                return true;
            } else {
                setToast({ type: 'error', text: apiError(json, 'Move Failed') });
                return false;
            }
        } catch {
            setToast({ type: 'error', text: 'Network Error' });
            return false;
        } finally {
            setPlayerActionLoading(false);
        }
    };

    const updateTournamentChipCount = async (tournamentId, entryId, chipCount, playerName) => {
        setPlayerActionLoading(true);
        const headers = { 'Content-Type': 'application/json' };
        try {
            // Direct Supabase-backed update via a lightweight API call
            const res = await commanderFetch('/api/commander/dealer/session-action', {
                method: 'POST', headers,
                body: JSON.stringify({
                    action: 'tournament_chip_update',
                    tournament_id: tournamentId,
                    entry_id: entryId,
                    chip_count: chipCount,
                    venue_id: venueId }) });
            const json = await parseApiResponse(res);
            if (json.success) {
                setToast({ type: 'success', text: `Chip Count Updated: ${chipCount.toLocaleString()} - ${playerName}` });
                broadcastChange('tables');
                broadcastChange('tournaments');
                fetchAll();
            } else {
                setToast({ type: 'error', text: apiError(json, 'Failed To Update Chips') });
            }
        } catch { setToast({ type: 'error', text: 'Network Error' }); }
        setPlayerActionLoading(false);
    };

    const stopSeatScannerMedia = useCallback(() => {
        scannerGenRef.current += 1;
        if (seatScannerTimeoutRef.current) {
            clearTimeout(seatScannerTimeoutRef.current);
            seatScannerTimeoutRef.current = null;
        }
        if (seatScanIntervalRef.current) {
            clearTimeout(seatScanIntervalRef.current);
            seatScanIntervalRef.current = null;
        }
        if (seatScannerStreamRef.current) {
            seatScannerStreamRef.current.getTracks().forEach((t) => {
                try { t.onended = null; } catch { /* ignore */ }
                try { t.stop(); } catch { /* ignore */ }
            });
            seatScannerStreamRef.current = null;
        }
        if (seatScannerVideoRef.current) {
            try { seatScannerVideoRef.current.srcObject = null; } catch { /* ignore */ }
        }
    }, []);

    const closeSeatScanner = useCallback(() => {
        stopSeatScannerMedia();
        seatScanSessionRef.current += 1;
        seatSubmitRef.current = false;
        setSeatScanBusy(false);
        setSeatScanError('');
        setSeatScanner(null);
    }, [stopSeatScannerMedia]);

    const handleSeatScan = async (qrData, tableNumber, seatNumber) => {
        if (!qrData || !tableNumber) return;
        const trimmedCode = String(qrData).trim();
        if (isStaffBadgeScan(classifyHardwareScan(trimmedCode))) {
            closeSeatScanner();
            seatSubmitRef.current = false;
            setScanningTable(tableNumber);
            await handleDealerScan(trimmedCode, { fromCamera: true, tableNumberOverride: tableNumber });
            return;
        }
        // The window stays open until the server answers. It used to close first,
        // so a refusal was a four second toast behind nothing.
        const session = seatScanSessionRef.current;
        const stillOpen = () => seatScanSessionRef.current === session;
        const refuse = (message) => {
            if (!stillOpen()) {
                setToast({ type: 'error', text: message });
                return;
            }
            seatRefusedCodeRef.current = { code: trimmedCode, lastSeen: Date.now() };
            setSeatScanError(message);
            if (!seatCameraFailedRef.current) startSeatScannerCamera(tableNumber, seatNumber, seatCameraFacing);
        };
        stopSeatScannerMedia();
        setSeatScanError('');
        setSeatScanBusy(true);
        setPlayerActionLoading(true);
        try {
            const res = await commanderFetch('/api/commander/dealer/player-scan-in', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ qr_code: qrData, table_number: tableNumber, seat_number: seatNumber, venue_id: venueId }) });
            const json = await parseApiResponse(res);
            if (json.success) {
                const payload = apiData(json);
                const targetTable = tables.find(t => (t.table_number || t.number) === tableNumber);
                const isTournScan = payload.mode === 'tournament' || (targetTable && isTournamentTable(targetTable));
                const seatedAt = payload.seat_number || seatNumber;
                if (stillOpen()) closeSeatScanner();
                setToast({
                    type: 'success',
                    text: isTournScan
                        ? `${payload.player_name} Seated & Verified At S${seatedAt}`
                        : `${payload.player_name} Seated At S${seatedAt}`,
                });
                broadcastChange('tables');
                if (isTournScan) broadcastChange('tournaments');
                fetchAll();
            } else {
                refuse(apiError(json, 'Could Not Seat Player'));
            }
        } catch {
            refuse('Network Error. Check The Seat, Then Scan Again.');
        } finally {
            setPlayerActionLoading(false);
            if (stillOpen()) {
                seatSubmitRef.current = false;
                setSeatScanBusy(false);
            }
        }
    };
    handleSeatScanRef.current = handleSeatScan;

    const startSeatScannerCamera = useCallback((tableNumber, seatNumber, facingMode, { retry = false } = {}) => {
        stopSeatScannerMedia();
        const gen = scannerGenRef.current;
        seatCameraFailedRef.current = false;
        setSeatCamera({ state: 'starting', message: '' });
        // Wait for the modal + video element to mount before acquiring camera
        seatScannerTimeoutRef.current = setTimeout(async () => {
            seatScannerTimeoutRef.current = null;
            if (scannerGenRef.current !== gen) return;
            try {
                const stream = await acquireTabletCameraStream(facingMode);
                // If scanner was closed or flipped while getUserMedia was pending, release tracks immediately
                if (scannerGenRef.current !== gen) {
                    stream.getTracks().forEach((t) => { try { t.onended = null; } catch { /* ignore */ } t.stop(); });
                    return;
                }
                seatScannerStreamRef.current = stream;
                setSeatCamera({ state: 'live', message: '' });
                const seatScanStartMs = Date.now();
                // Poll for video element mount (up to 2s)
                let attempts = 0;
                const waitForVideo = () => {
                    if (scannerGenRef.current !== gen) {
                        if (seatScannerStreamRef.current === stream) {
                            stream.getTracks().forEach((t) => { try { t.onended = null; } catch { /* ignore */ } t.stop(); });
                            seatScannerStreamRef.current = null;
                        }
                        return;
                    }
                    if (seatScannerVideoRef.current) {
                        seatScannerVideoRef.current.srcObject = stream;
                        seatScannerVideoRef.current.play().catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
                    } else if (attempts < 20) {
                        attempts++;
                        seatScannerTimeoutRef.current = setTimeout(waitForVideo, 100);
                        return;
                    }
                    // Cross-browser QR decoding (native BarcodeDetector + lazy zxing-wasm fallback for iPad Safari)
                    Promise.all([
                        import('../../src/lib/commander/registerQrFallback'),
                        import('../../src/lib/commander/qrDecode'),
                    ]).then(([{ ensureQrFallbackInstalled }, { decodeQrFromSource }]) => {
                        if (scannerGenRef.current !== gen) return;
                        ensureQrFallbackInstalled();
                        const scheduleSeatDetect = async () => {
                            if (scannerGenRef.current !== gen) return;
                            if (!seatScannerStreamRef.current || !seatScannerVideoRef.current) return;
                            const delay = computeAdaptiveScanDelayMs(Date.now() - seatScanStartMs, {
                                hidden: typeof document !== 'undefined' && document.hidden,
                            });
                            if (delay === null) {
                                seatScanIntervalRef.current = setTimeout(scheduleSeatDetect, 600);
                                return;
                            }
                            if (seatScannerVideoRef.current.readyState >= 2) {
                                try {
                                    const t0 = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
                                    const decoded = await decodeQrFromSource(seatScannerVideoRef.current);
                                    if (scannerGenRef.current !== gen) return;
                                    if (decoded?.ok && decoded.value) {
                                        if (decoded.via === 'native') {
                                            const t1 = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
                                            recordCameraScanMetric({ engine: 'native', decodeMs: Math.max(0, Math.round(t1 - t0)) });
                                        }
                                        if (seatSubmitRef.current) return;
                                        const refused = seatRefusedCodeRef.current;
                                        const seenAt = Date.now();
                                        if (refused.code === String(decoded.value).trim() && seenAt - refused.lastSeen < 1500) {
                                            refused.lastSeen = seenAt;
                                        } else {
                                            seatSubmitRef.current = true;
                                            handleSeatScanRef.current?.(decoded.value, tableNumber, seatNumber);
                                            return;
                                        }
                                    }
                                } catch (e) { console.warn('[table-tablets.js]', e); }
                            }
                            if (scannerGenRef.current === gen && seatScannerStreamRef.current) {
                                seatScanIntervalRef.current = setTimeout(scheduleSeatDetect, delay);
                            }
                        };
                        seatScanIntervalRef.current = setTimeout(scheduleSeatDetect, 180);
                    }).catch(() => {});
                };
                waitForVideo();
            } catch (err) {
                if (scannerGenRef.current !== gen) return;
                seatCameraFailedRef.current = true;
                setSeatCamera({
                    state: 'error',
                    message: cameraFailureText(formatCameraError(err, { manualHint: 'Scan Or Type The Code Below.' }), retry),
                });
            }
        }, 300);
    }, [stopSeatScannerMedia]);

    const openSeatScanner = (tableNumber, seatNumber) => {
        seatSubmitRef.current = false; // fresh scan session
        seatScanSessionRef.current += 1;
        seatRefusedCodeRef.current = { code: '', lastSeen: 0 };
        setSeatScanBusy(false);
        setSeatScanError('');
        setManualSeatCode('');
        const targetTable = tables.find(t => (t.table_number || t.number) === tableNumber);
        setSeatScanner({
            tableNumber,
            seatNumber,
            isTournament: Boolean(targetTable && isTournamentTable(targetTable)),
        });
        setShowPlayerMenu(null);
        startSeatScannerCamera(tableNumber, seatNumber, seatCameraFacing);
    };

    const toggleSeatCamera = useCallback(() => {
        if (!seatScanner) return;
        const nextFacing = seatCameraFacing === 'environment' ? 'user' : 'environment';
        setSeatCameraFacing(nextFacing);
        startSeatScannerCamera(seatScanner.tableNumber, seatScanner.seatNumber, nextFacing);
    }, [seatScanner, seatCameraFacing, startSeatScannerCamera]);

    const retrySeatCamera = useCallback(() => {
        if (!seatScanner) return;
        startSeatScannerCamera(seatScanner.tableNumber, seatScanner.seatNumber, seatCameraFacing, { retry: true });
    }, [seatScanner, seatCameraFacing, startSeatScannerCamera]);

    // The + on an open seat in the table list: open that table and the scan for
    // that exact seat together. The rest of the card still just opens the table.
    const openSeatFromList = (event, table, seatNumber) => {
        event.preventDefault();
        event.stopPropagation();
        haptic('light');
        openTableFullscreen(table);
        openSeatScanner(table.table_number || table.number, seatNumber);
    };

    // USB / Bluetooth hardware wedge listener while Seat Scanner modal is open
    useEffect(() => {
        if (!seatScanner || typeof window === 'undefined') return undefined;
        const onHardwareScan = (event) => {
            const scan = hardwareSeatScan(event?.detail);
            if (!scan) return;
            event.preventDefault();
            if (seatSubmitRef.current) return;
            if (scan.refusal) { setSeatScanError(scan.refusal); return; }
            seatSubmitRef.current = true;
            handleSeatScanRef.current?.(scan.code, seatScanner.tableNumber, seatScanner.seatNumber);
        };
        window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
        return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    }, [seatScanner]);

    // USB / Bluetooth hardware wedge listener while Dealer Scan-In modal is open
    // (accepts both STAFF- badges AND employee player CMD-/CMDV2. cards hands-free)
    useEffect(() => {
        if (!scanningTable || typeof window === 'undefined') return undefined;
        const onHardwareScan = (event) => {
            const parsed = event?.detail;
            if (!parsed || (parsed.kind !== 'staff_badge' && parsed.kind !== 'member_card' && parsed.kind !== 'barcode_id' && parsed.kind !== 'raw_scan')) return;
            const code = String(parsed.code || parsed.raw || '').trim();
            if (!code || dealerScanSubmitRef.current) return;
            event.preventDefault();
            handleDealerScanRef.current?.(code, { fromCamera: false });
        };
        window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
        return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    }, [scanningTable]);

    // USB / Bluetooth hardware wedge listener while Manager PIN Unlock modal is open
    // Allows a manager/owner/admin to scan their staff badge or linked player card to unlock.
    useEffect(() => {
        if (!showPinModal || typeof window === 'undefined') return undefined;
        const onHardwareScan = (event) => {
            const parsed = event?.detail;
            if (!parsed || (parsed.kind !== 'staff_badge' && parsed.kind !== 'member_card' && parsed.kind !== 'barcode_id' && parsed.kind !== 'raw_scan')) return;
            const code = String(parsed.code || parsed.raw || '').trim();
            if (!code || pinLoading) return;
            event.preventDefault();
            handleBadgeUnlock(code);
        };
        window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
        return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    }, [showPinModal, pinLoading, handleBadgeUnlock]);

    // Always-listening hands-free dealer push-in on locked table screen:
    // If a USB/Bluetooth scanner emits a STAFF- badge while locked with no modal open,
    // push the dealer in directly without requiring a tap on the dealer puck.
    useEffect(() => {
        const lockedNum = Number(lockedTable);
        if (!Number.isInteger(lockedNum) || lockedNum < 1 || !venueId || typeof window === 'undefined') return undefined;
        const anyModalOpen = Boolean(
            showPinModal || scanningTable || seatScanner || quickPairMode !== null
            || showPlayerMenu || highHandModal || addTimeModal || crossTableMoveFor
        );
        if (anyModalOpen) return undefined;
        const onHardwareScan = async (event) => {
            const parsed = event?.detail;
            if (!parsed || (!isStaffBadgeScan(parsed) && parsed.source !== 'web_nfc')) return;
            const code = String(parsed.code || parsed.raw || '').trim();
            if (!code || dealerScanSubmitRef.current) return;
            event.preventDefault();
            dealerScanSubmitRef.current = true;
            try {
                const res = await commanderFetch('/api/commander/dealer/scan-in', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ venue_id: venueId, qr_code: code, table_number: lockedNum }),
                });
                const json = await parseApiResponse(res);
                if (json.success) {
                    playScanTone('success');
                    triggerTabletScanFeedback('success');
                    const scanPayload = apiData(json);
                    const dName = scanPayload?.dealer?.name || 'Dealer';
                    setToast({ type: 'success', text: `${dName} Scanned In At Table ${lockedNum}` });
                    if (scanPayload?.clocked_in === false && scanPayload?.staff_id) {
                        setUnclockedDealerPrompt({ staff_id: scanPayload.staff_id, dealer_name: dName });
                    }
                    if (scanPayload?.previous_dealer_ended && scanPayload?.outgoing_next_assignment?.label) {
                        showOutgoingNextFlash(scanPayload.previous_dealer_ended, scanPayload.outgoing_next_assignment.label);
                    }
                    fetchAll();
                    broadcastChange('dealers');
                    broadcastChange('tables');
                } else {
                    playScanTone('error');
                    triggerTabletScanFeedback('error');
                    setToast({ type: 'error', text: apiError(json, 'Could Not Scan Dealer In') });
                }
            } catch {
                playScanTone('error');
                triggerTabletScanFeedback('error');
            } finally {
                dealerScanSubmitRef.current = false;
            }
        };
        window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
        let nfcStop = () => {};
        startNfcBadgeListener({
            onScan: (code) => {
                if (typeof window !== 'undefined' && code) {
                    window.dispatchEvent(new CustomEvent(HARDWARE_SCAN_EVENT, {
                        detail: { kind: 'staff_badge', code, raw: code, source: 'web_nfc' },
                    }));
                }
            },
        }).then((handle) => {
            if (handle?.supported) setNfcReady(true);
            if (typeof handle?.stop === 'function') nfcStop = handle.stop;
        }).catch(() => {});
        return () => {
            window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
            nfcStop();
        };
    }, [lockedTable, venueId, showPinModal, scanningTable, seatScanner, quickPairMode, showPlayerMenu, highHandModal, addTimeModal, crossTableMoveFor, fetchAll]);

    // Idle / closed-table screen saver: dims OLED/LCD if locked table has 0 seated
    // players and no active game for 15+ minutes; tap anywhere to wake immediately.
    useEffect(() => {
        if (!lockedTable || !fullscreenTable || typeof window === 'undefined') {
            setIdleScreenSaverActive(false);
            return undefined;
        }
        const seatsOccupied = asArray(fullscreenTable.seats).filter((s) => s && (s.player_name || s.member_id || s.player_id)).length;
        const liveGame = getTableGame(fullscreenTable);
        const isClosedAndEmpty = seatsOccupied === 0 && (!liveGame || liveGame.status === 'closed');
        if (!isClosedAndEmpty) {
            setIdleScreenSaverActive(false);
            return undefined;
        }
        const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
        let timer = setTimeout(() => setIdleScreenSaverActive(true), IDLE_TIMEOUT_MS);
        const resetIdle = () => {
            setIdleScreenSaverActive(false);
            clearTimeout(timer);
            timer = setTimeout(() => setIdleScreenSaverActive(true), IDLE_TIMEOUT_MS);
        };
        window.addEventListener('pointerdown', resetIdle, { passive: true });
        window.addEventListener('keydown', resetIdle);
        return () => {
            clearTimeout(timer);
            window.removeEventListener('pointerdown', resetIdle);
            window.removeEventListener('keydown', resetIdle);
        };
    }, [lockedTable, fullscreenTable]);

    const fleetHealthAlerts = useMemo(() => {
        const nowMs = Date.now();
        const weakChargerTables = new Set();
        if (displayStatus && typeof displayStatus === 'object') {
            for (const [key, rawEntry] of Object.entries(displayStatus)) {
                const entry = Array.isArray(rawEntry) ? rawEntry[0] : rawEntry;
                const tNum = Number(entry?.table_number ?? key);
                const pct = entry?.telemetry?.battery_pct ?? entry?.battery_pct;
                const chg = entry?.telemetry?.battery_charging ?? entry?.battery_charging;
                if (Number.isInteger(tNum) && typeof chg === 'boolean' && Number.isFinite(Number(pct))) {
                    const samples = (batterySamplesByTableRef.current[tNum] || []).slice(-11);
                    if (chg) {
                        samples.push({ ts: nowMs, batteryPct: Number(pct), charging: true });
                        batterySamplesByTableRef.current[tNum] = samples;
                        if (detectWeakCharger(samples).isWeak) weakChargerTables.add(tNum);
                    } else {
                        batterySamplesByTableRef.current[tNum] = [];
                    }
                }
            }
        }
        const result = computeFleetHealthAlerts(displayStatus, nowMs, {
            prevChargingByTable: prevChargingByTableRef.current,
            weakChargerTables,
            assetTagsByTable: assetTags,
        });
        if (displayStatus && typeof displayStatus === 'object') {
            const nextMap = { ...prevChargingByTableRef.current };
            for (const [key, rawEntry] of Object.entries(displayStatus)) {
                const entry = Array.isArray(rawEntry) ? rawEntry[0] : rawEntry;
                const tNum = Number(entry?.table_number ?? key);
                const chg = entry?.telemetry?.battery_charging ?? entry?.battery_charging;
                if (Number.isInteger(tNum) && typeof chg === 'boolean') {
                    nextMap[tNum] = chg;
                }
            }
            prevChargingByTableRef.current = nextMap;
        }
        return result;
    }, [displayStatus, assetTags]);

    // ── Renders a single table visualization (reused in grid and fullscreen) ──
    const renderTableVisual = (table, isFullscreen = false) => {
        const tNum = table.table_number || table.number;
        const maxSeats = table.max_seats || 9;
        const game = getTableGame(table);
        const seatData = asArray(table.seats);
        const { dealerPos, seatPositions } = computeSeatPositions(maxSeats);
        const isTourn = isTournamentTable(table);
        const seatArr = Array.from({ length: maxSeats }, (_, i) => ({
            number: i + 1,
            taken: seatData.find(s => Number(s?.seat_number) === i + 1) || null,
        }));

        // Seat badges scale with the seat box. Fullscreen reaches full size at
        // 1100px. The two-column grid gives each table ~590px on a 1280px
        // desktop, where the old full-size badges overlapped (Sam x Chris,
        // dealer x seat 1), so the grid reaches full size only at 760px.
        const sp = seatScale(isFullscreen ? 1100 : 760);
        const avatarSize = sp(isFullscreen ? 64 : 52, 20);
        const fontSize = sp(isFullscreen ? 14 : 13, 9);
        const nameMaxWidth = sp(isFullscreen ? 140 : 110, 40);

        return (
            <div className={isFullscreen ? "tt-landscape tt-premium" : "tt-landscape tt-mini tt-premium"} data-tablet-theme={tabletTheme(background.theme)} data-dark-surface="true" style={clubArenaRoomStyle({ ...(isFullscreen || background.current === 'black-diamond' ? { backgroundColor: 'transparent', backgroundImage: 'none', } : tabletRoomStyle(background.current)), position: 'relative', width: '100%', paddingBottom: '64%', overflow: isFullscreen ? 'visible' : 'hidden', borderRadius: isFullscreen ? 0 : 12 })}>
                <div className={SEAT_BOX_CLASS} style={{ ...SEAT_BOX_STYLE, position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: '1 / 1', marginTop: '-18%' }}>
                    {/* Club Arena table skin (felt + rail) */}
                    <ClubArenaTableFelt tabletTheme={tabletTheme(background.theme)} />

                    {/* Game info in center */}
                    <div className="ca-seat-center" style={{
                        position: 'absolute', top: '50%', left: '50%',
                        transform: 'translate(-50%, -50%)', zIndex: 5, textAlign: 'center' }}>
                        <TabletFeltIdentity venueName={venueName} isTournament={isTourn}
                            tournament={table._tournamentData || table.tournament}
                            gameName={getFullGameName(game?.game_type || table.game_type)}
                            stakes={formatStakes(game?.stakes || table.stakes)} />
                        {table._seatsUnavailable && (
                            <div role="status">
                                <p>Could Not Load Table Tablets</p>
                                {isFullscreen && <SatinButton variant="secondary" size="md" onClick={() => fetchAll()}>Retry</SatinButton>}
                            </div>
                        )}
                        {!table._seatsUnavailable && isFullscreen && !lockedTable && (
                            <SatinButton className="tt-center-camera" variant="secondary" size="sm" onClick={() => openSeatScanner(tNum, seatArr.find(s => !s.taken)?.number || 1)}>
                                Open Camera
                            </SatinButton>
                        )}
                        {!isTourn && table.table_purpose === 'must_move' && (
                            <div style={{ fontSize: sp(isFullscreen ? 11 : 9, 8), fontWeight: 800, marginTop: 6, padding: '2px 10px', borderRadius: 4, display: 'inline-block', letterSpacing: 1.5, textTransform: 'uppercase', background: isTournamentTable(table) ? 'rgba(16, 84, 174,0.25)' : table.table_purpose === 'must_move' ? 'rgba(16, 84, 174,0.3)' : 'rgba(16, 84, 174,0.25)', color: '#F2F7FF', border: `1px solid ${isTournamentTable(table) ? 'rgba(16, 84, 174,0.5)' : table.table_purpose === 'must_move' ? 'rgba(16, 84, 174,0.5)' : 'rgba(16, 84, 174,0.4)'}` }}>
                                {isTournamentTable(table) ? 'Tournament' : table.table_purpose === 'must_move' ? 'Must Move' : 'Main Game'}
                            </div>
                        )}
                    </div>

                    {/* Dealer badge - card style matching player cards */}
                    {(() => {
                        const dealerName = dealerMap[tNum]?.name || game?.dealer_name || 'No Dealer';
                        return (
                            <div
                                className={seatClass(50, 'ca-seat--dealer')}
                                role={isFullscreen ? 'button' : undefined}
                                tabIndex={isFullscreen ? 0 : undefined}
                                aria-label={isFullscreen ? 'Scan Dealer In' : undefined}
                                onKeyDown={isFullscreen ? (e) => {
                                    if (e.key !== 'Enter' && e.key !== ' ') return;
                                    e.preventDefault();
                                    e.stopPropagation();
                                    if (!e.repeat) e.currentTarget.click();
                                } : undefined}
                                onClick={isFullscreen ? (e) => { e.stopPropagation(); haptic(); openDealerScan(tNum); } : undefined}
                                style={{
                                    position: 'absolute', top: dealerPos.top, left: dealerPos.left,
                                    transform: 'translate(-50%, -50%)', zIndex: 3,
                                    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: sp(4, 1),
                                    cursor: isFullscreen ? 'pointer' : 'default' }}>
                                {/* Dealer card */}
                                <div className="ca-seat__card" style={{
                                    display: 'flex', flexDirection: 'row', alignItems: 'center', gap: sp(8, 3),
                                    background: 'rgba(36,37,38,0.9)',
                                    borderRadius: sp(12, 6),
                                    padding: `${sp(5, 2)} ${sp(10, 4)} ${sp(5, 2)} ${sp(5, 2)}`,
                                    border: `2px solid ${isFullscreen ? 'rgba(16, 84, 174,0.8)' : 'rgba(16, 84, 174,0.6)'}`,
                                    backdropFilter: 'blur(6px)',
                                    minWidth: sp(isFullscreen ? 80 : 70, 30) }}>
                                    {/* D avatar circle */}
                                    <div className="ca-seat__avatar" style={clubArenaDealerPuckStyle(avatarSize)}>
                                        <SeatPortrait player={dealerMap[tNum]} />
                                    </div>
                                    {/* Name + DEALER label + live down timer */}
                                    <div className="ca-seat__text" style={{ overflow: 'hidden' }}>
                                        {(() => {
                                            const downInfo = formatDealerDownMinutes(dealerMap[tNum]?.started_at);
                                            return (
                                                <span className="tt-dealer-label" style={downInfo?.overdue ? { color: '#F2F7FF', fontWeight: 900 } : undefined}>
                                                    Dealer{downInfo ? ` · ${downInfo.label}` : ''}
                                                </span>
                                            );
                                        })()}
                                        <div className="ca-seat__name" style={{
                                            fontSize, fontWeight: 600, lineHeight: 1.2,
                                            color: '#F2F7FF',
                                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                            maxWidth: nameMaxWidth }}>
                                            {dealerName}
                                        </div>
                                        <div className="ca-seat__meta" style={{ fontSize: sp(isFullscreen ? 11 : 10, 8), fontWeight: 700, color: '#F2F7FF', lineHeight: 1.2, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                                            {isFullscreen ? 'Tap To Scan' : 'Dealer'}
                                        </div>
                                    </div>
                                </div>

                            </div>
                        );
                    })()}

                    {/* Seat badges - matching tables.js avatar style */}
                    {!table._seatsUnavailable && seatArr.slice(0, seatPositions.length).map((seat, idx) => {
                        const pos = seatPositions[idx];
                        const isOccupied = !!seat.taken;
                        const isPendingVerify = isOccupied && isTourn && isTournamentSeatPendingVerification(seat.taken);
                        const isIncomingMove = isOccupied && isTourn && Boolean(seat.taken?.incoming_move);
                        const isBlindedOff = isOccupied && isTourn && Boolean(seat.taken?.absent_marked);
                        const fullName = seat.taken?.player_name || '';
                        const membershipRequired = !isTourn && seat.taken?.membership_required === true;
                        const memberActive = membershipRequired && seat.taken?.membership_valid === true;

                        const seatOpensFromList = !isFullscreen && !isOccupied && !movingPlayer;
                        const leftPct = parseFloat(pos.left);
                        const badgeTransform = 'translate(-50%, -50%)';
                        const badgeDirection = 'column';

                        // Timer computation - live 1-second countdown (FREEZE when paused/meal_break)
                        let timerText = null, timerColor = null, timerUrgent = false;
                        const isPausedOrBreak = seat.taken?.session_status === 'paused' || seat.taken?.session_status === 'meal_break';
                        if (isOccupied && !isTourn && seat.taken?.has_time_clock === true) {
                            if (seat.taken.time_remaining != null) {
                                const rem = isPausedOrBreak ? Math.max(0, seat.taken.time_remaining) : adjustTime(seat.taken.time_remaining);
                                timerText = rem <= 0 ? 'EXPIRED' : (isPausedOrBreak ? `Paused ${formatTime(rem)}` : formatTime(rem));
                                timerColor = isPausedOrBreak ? '#9FB3C8' : getTimerColor(rem);
                                timerUrgent = cashClockUrgent(seat.taken, rem);
                            }
                        }

                        return (
                            <div key={seat.number}
                                className={seatClass(leftPct)} data-seat={seat.number}
                                data-empty={!isOccupied ? 'true' : undefined}
                                {...playerPress(`${tNum}:${seat.number}`, () => { haptic('light'); setShowPlayerMenu({ ...seat, tableNumber: tNum }); }, !isFullscreen || !isOccupied || Boolean(movingPlayer))}
                                role={isFullscreen || seatOpensFromList ? 'button' : undefined}
                                tabIndex={isFullscreen || seatOpensFromList ? 0 : undefined}
                                aria-haspopup={(isOccupied && isFullscreen) || seatOpensFromList ? 'dialog' : undefined}
                                aria-label={seatOpensFromList ? `Table ${tNum} Seat ${seat.number} Open - Scan A Player In` : isFullscreen ? `Seat ${seat.number} ${fullName || 'Open Seat'}${isOccupied ? ', Hold For Player Menu' : ''}` : undefined}
                                onKeyDown={isFullscreen ? (e) => {
                                    if (e.target !== e.currentTarget || !['Enter', ' '].includes(e.key)) return;
                                    e.preventDefault();
                                    if (isOccupied) setShowPlayerMenu({ ...seat, tableNumber: tNum });
                                    else openSeatScanner(tNum, seat.number);
                                } : seatOpensFromList ? (e) => {
                                    if (e.target !== e.currentTarget || !['Enter', ' '].includes(e.key)) return;
                                    openSeatFromList(e, table, seat.number);
                                } : undefined}
                                onClick={isFullscreen ? () => {
                                    haptic('light');
                                    if (movingPlayer && !isOccupied) {
                                        // Complete the move
                                        (async () => {
                                            const srcTable = tables.find(t => (t.table_number || t.number) === movingPlayer.tableNumber);
                                            const isTournMove = srcTable && isTournamentTable(srcTable);
                                            if (isTournMove && movingPlayer.seat?.taken?.entry_id && movingPlayer.seat?.taken?.tournament_id) {
                                                await moveTournamentPlayer(
                                                    movingPlayer.seat.taken.tournament_id,
                                                    movingPlayer.seat.taken.entry_id,
                                                    tNum,
                                                    seat.number,
                                                    movingPlayer.player_name, movingPlayer.tableNumber, movingPlayer.seat.number
                                                );
                                            } else if (!isTournMove) {
                                                const json = await callSessionAction(movingPlayer.tableNumber, movingPlayer.seat.number, 'move', { target_seat: seat.number });
                                                if (json.success) {
                                                    setToast({ type: 'success', text: `${apiData(json).player_name} Moved S${apiData(json).from_seat} → S${apiData(json).to_seat}` });
                                                    broadcastChange('tables');
                                                    fetchAll();
                                                } else {
                                                    setToast({ type: 'error', text: json.error || 'Move Failed' });
                                                }
                                            } else {
                                                setToast({ type: 'error', text: 'Missing Entry Data - Try Refreshing' });
                                            }
                                            setMovingPlayer(null);
                                        })();
                                        return;
                                    }
                                    if (movingPlayer && isOccupied) { setToast({ type: 'error', text: 'Seat Occupied - Pick An Empty Seat' }); return; }
                                    if (isOccupied) setShowPlayerMenu({ ...seat, tableNumber: tNum });
                                    else openSeatScanner(tNum, seat.number);
                                } : seatOpensFromList ? (e) => openSeatFromList(e, table, seat.number) : undefined}
                                style={{
                                    position: 'absolute', top: pos.top, left: pos.left,
                                    transform: badgeTransform, zIndex: 2,
                                    cursor: isFullscreen || seatOpensFromList ? 'pointer' : 'default',
                                    display: 'flex', flexDirection: badgeDirection, alignItems: 'center', gap: sp(8, 3),
                                    background: 'rgba(36,37,38,0.9)',
                                    borderRadius: sp(12, 6),
                                    padding: `${sp(5, 2)} ${sp(10, 4)} ${sp(5, 2)} ${sp(5, 2)}`,
                                    border: `2px solid ${isOccupied
                                        ? (isPendingVerify ? 'rgba(239, 68, 68, 0.85)' : memberActive ? 'rgba(16, 84, 174,0.7)' : membershipRequired ? 'rgba(239,68,68,0.5)' : 'rgba(16, 84, 174,0.5)')
                                        : 'rgba(62,64,66,0.6)'}`,
                                    backdropFilter: 'blur(6px)',
                                    minWidth: sp(isFullscreen ? 80 : 70, 30) }}>
                                <span className="tt-seat-number" aria-hidden="true">{seat.number}</span>
                                {/* Avatar circle */}
                                <div className="ca-seat__avatar" style={{
                                    position: 'relative',
                                    width: avatarSize, height: avatarSize, borderRadius: '50%', flexShrink: 0,
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    background: isOccupied
                                        ? 'var(--sd-cobalt, #1054AE)'
                                        : 'rgba(255,255,255,0.06)',
                                    border: `2px solid ${isOccupied
                                        ? (isPendingVerify ? '#EF4444' : memberActive ? '#1054AE' : membershipRequired ? '#EF4444' : '#1054AE')
                                        : 'rgba(62,64,66,0.5)'}`,
                                    overflow: 'visible' }}>
                                    {isOccupied ? (
                                        <SeatPortrait player={seat.taken} seat={seat.number} />
                                    ) : (
                                        <span className="tt-open-plus" aria-hidden="true">+</span>
                                    )}
                                    {/* Missed Blinds Sticker - overlays top-right of avatar without clipping */}
                                    {isOccupied && (seat.taken?.missed_blinds || 0) > 0 && (
                                        <div style={{
                                            position: 'absolute', top: -4, right: -4,
                                            width: sp(isFullscreen ? 22 : 18, 10), height: sp(isFullscreen ? 22 : 18, 10),
                                            borderRadius: '50%',
                                            background: (seat.taken.missed_blinds >= 2) ? '#EF4444' : '#1054AE',
                                            border: '2px solid #0A1829',
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            fontSize: sp(isFullscreen ? 10 : 8, 6), fontWeight: 900, color: '#fff',
                                            boxShadow: '0 2px 6px rgba(0,0,0,0.6)',
                                            zIndex: 3 }}>
                                            {seat.taken.missed_blinds}
                                        </div>
                                    )}
                                </div>
                                {/* Name + Timer / Tournament Chips & Verification */}
                                <div className="ca-seat__text" style={{ overflow: 'hidden', textAlign: 'center' }}>
                                    <div className="ca-seat__name" style={{
                                        fontSize, fontWeight: 600, lineHeight: 1.2,
                                        color: isOccupied ? '#F2F7FF' : (movingPlayer && isFullscreen ? '#F2F7FF' : '#BDD0E2'),
                                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                        maxWidth: nameMaxWidth, position: 'relative' }}>
                                        {isOccupied ? fullName : (movingPlayer && isFullscreen ? 'Move Here' : 'Open Seat')}

                                    </div>
                                    {/* Tournament Chip Count */}
                                    {isOccupied && seat.taken?.current_chips != null && (
                                        <div className="ca-seat__meta" style={{
                                            fontSize: sp(isFullscreen ? 12 : 11, 8),
                                            fontWeight: 700,
                                            color: '#F2F7FF',
                                            fontFamily: 'monospace',
                                            lineHeight: 1.2 }}>
                                            {Number(seat.taken.current_chips).toLocaleString()} Chips
                                        </div>
                                    )}
                                    {/* Tournament Incoming Move / Blinded Off / Pending Verification Badges + One-Tap Verify */}
                                    {(isIncomingMove || isBlindedOff || isPendingVerify) && (
                                        <div className="ca-seat__meta" style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: sp(4, 2),
                                            marginTop: sp(2, 1),
                                            flexWrap: 'wrap' }}>
                                            {isIncomingMove && (
                                                <span
                                                    data-testid={`incoming-move-badge-t${tNum}-s${seat.number}`}
                                                    style={{
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        padding: `${sp(1, 1)} ${sp(6, 3)}`,
                                                        borderRadius: sp(999, 999),
                                                        fontSize: sp(isFullscreen ? 10 : 9, 7),
                                                        fontWeight: 800,
                                                        background: 'rgba(16, 84, 174, 0.3)',
                                                        border: '1px solid #1054AE',
                                                        color: '#F2F7FF',
                                                        lineHeight: 1.2,
                                                        whiteSpace: 'nowrap' }}
                                                >
                                                    Incoming Move
                                                </span>
                                            )}
                                            {isBlindedOff && (
                                                <span
                                                    data-testid={`blinded-off-badge-t${tNum}-s${seat.number}`}
                                                    style={{
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        padding: `${sp(1, 1)} ${sp(6, 3)}`,
                                                        borderRadius: sp(999, 999),
                                                        fontSize: sp(isFullscreen ? 10 : 9, 7),
                                                        fontWeight: 800,
                                                        background: 'rgba(239, 68, 68, 0.24)',
                                                        border: '1px solid rgba(239, 68, 68, 0.85)',
                                                        color: '#FCA5A5',
                                                        lineHeight: 1.2,
                                                        whiteSpace: 'nowrap' }}
                                                >
                                                    Blinded Off
                                                </span>
                                            )}
                                            {isPendingVerify && (
                                                <span
                                                    data-testid={`pending-verify-badge-t${tNum}-s${seat.number}`}
                                                    style={{
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        padding: `${sp(1, 1)} ${sp(6, 3)}`,
                                                        borderRadius: sp(999, 999),
                                                        fontSize: sp(isFullscreen ? 10 : 9, 7),
                                                        fontWeight: 800,
                                                        background: 'rgba(239, 68, 68, 0.18)',
                                                        border: '1px solid rgba(239, 68, 68, 0.75)',
                                                        color: '#FCA5A5',
                                                        lineHeight: 1.2,
                                                        whiteSpace: 'nowrap' }}
                                                >
                                                    Pending Verify
                                                </span>
                                            )}
                                            {isPendingVerify && seat.taken?.entry_id && (seat.taken?.tournament_id || table.tournament_id) && (
                                                <SatinChip
                                                    selected={false}
                                                    disabled={playerActionLoading}
                                                    data-testid={`quick-verify-btn-t${tNum}-s${seat.number}`}
                                                    aria-label={`Verify ${fullName} Active`}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        haptic('heavy');
                                                        verifyTournamentPlayer(
                                                            seat.taken.tournament_id || table.tournament_id,
                                                            seat.taken.entry_id,
                                                            tNum,
                                                            seat.number,
                                                            fullName || 'Player'
                                                        );
                                                    }}
                                                    style={{
                                                        padding: `${sp(2, 1)} ${sp(8, 4)}`,
                                                        fontSize: sp(isFullscreen ? 10 : 9, 7),
                                                        minHeight: isFullscreen ? sp(28, 22) : sp(22, 18),
                                                        lineHeight: 1.1 }}
                                                >
                                                    Verify
                                                </SatinChip>
                                            )}
                                        </div>
                                    )}
                                    {/* Session Status (Paused / Meal Break only - never defaults unknown/tournament status) */}
                                    {isOccupied && (seat.taken?.session_status === 'paused' || seat.taken?.session_status === 'meal_break') && (
                                        <div className="ca-seat__meta" style={{ fontSize: sp(isFullscreen ? 11 : 10, 8), fontWeight: 700, color: '#FCA5A5', lineHeight: 1.2 }}>
                                            {seat.taken.session_status === 'paused' ? 'Paused' : 'Meal Break'}
                                        </div>
                                    )}
                                    {!isOccupied && isFullscreen && (
                                        <div className="ca-seat__meta tt-open-hint" style={{ fontSize: sp(10, 8) }}>{movingPlayer ? 'Tap To Confirm' : 'Tap To Seat'}</div>
                                    )}
                                    {timerText && (
                                        <div className="ca-seat__meta tt-cash-time" data-urgent={timerUrgent} style={{
                                            fontSize: sp(isFullscreen ? 13 : 12, 8), fontWeight: 700, color: timerColor,
                                            fontFamily: 'monospace', lineHeight: 1.2 }}>
                                            {timerText}
                                        </div>
                                    )}
                                    {isOccupied && seat.taken?.has_time_clock === true && seat.taken?.time_balance_minutes > 0 && (
                                        <div className="ca-seat__meta" style={{ fontSize: sp(isFullscreen ? 11 : 10, 8), color: '#F2F7FF', fontWeight: 600 }}>
                                            {Math.floor(seat.taken.time_balance_minutes)}m Balance
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        );
    };

    const renderCardTelemetryStrip = (tableNum) => {
        const tel = summarizeTableTelemetry(displayStatus?.[tableNum]);
        if (!tel) return null;
        const camLabel = tel.cameraPermission === 'granted'
            ? 'Camera Ready'
            : tel.cameraPermission === 'denied'
                ? 'Camera Denied'
                : tel.cameraPermission === 'prompt'
                    ? 'Camera Prompt'
                    : tel.cameraPermission === 'unavailable'
                        ? 'No Camera'
                        : null;
        const camDanger = tel.cameraPermission === 'denied';
        return (
            <div
                data-testid={`table-card-telemetry-${tableNum}`}
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    flexWrap: 'wrap',
                    padding: '6px 12px',
                    background: '#061321',
                    borderTop: '1px solid #2A4560',
                }}
            >
                {tel.lowBattery ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 800, background: 'rgba(239,68,68,0.2)', border: '1px solid rgba(248,113,113,0.65)', color: '#FCA5A5' }}>
                        <BatteryLow size={11} aria-hidden="true" /> {tel.pct !== null ? `${tel.pct}% Low` : 'Low Battery'}
                    </span>
                ) : tel.charging === true ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: 'rgba(16,84,174,0.18)', border: '1px solid rgba(16,84,174,0.5)', color: '#F2F7FF' }}>
                        <BatteryCharging size={11} aria-hidden="true" /> {tel.pct !== null ? `${tel.pct}% Charging` : 'Charging'}
                    </span>
                ) : tel.pct !== null ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: 'rgba(16,84,174,0.12)', border: '1px solid rgba(16,84,174,0.35)', color: '#BDD0E2' }}>
                        <Battery size={11} aria-hidden="true" /> {tel.pct}%
                    </span>
                ) : null}

                <span style={{
                    display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 700,
                    background: tel.syncMode === 'live' ? 'rgba(16,84,174,0.18)' : 'rgba(239,68,68,0.16)',
                    border: `1px solid ${tel.syncMode === 'live' ? 'rgba(16,84,174,0.5)' : 'rgba(248,113,113,0.55)'}`,
                    color: tel.syncMode === 'live' ? '#F2F7FF' : '#FCA5A5',
                }}>
                    {tel.syncMode === 'offline' ? <WifiOff size={10} aria-hidden="true" /> : <Wifi size={10} aria-hidden="true" />}
                    {tel.syncMode === 'live' ? 'Live' : tel.syncMode === 'polling' ? 'Polling' : 'Offline'}
                </span>

                {camLabel && (
                    <span style={{
                        display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: 999, fontSize: 10, fontWeight: 700,
                        background: camDanger ? 'rgba(239,68,68,0.18)' : 'rgba(16,84,174,0.12)',
                        border: `1px solid ${camDanger ? 'rgba(248,113,113,0.6)' : 'rgba(16,84,174,0.35)'}`,
                        color: camDanger ? '#FCA5A5' : '#BDD0E2',
                    }}>
                        {camDanger || tel.cameraPermission === 'unavailable' ? <CameraOff size={10} aria-hidden="true" /> : <Camera size={10} aria-hidden="true" />}
                        {camLabel}
                    </span>
                )}
            </div>
        );
    };

    const sharedOverlays = (
        <>
            {fullscreenTable && (
                <MysteryChestOverlay role="table" released={!fullscreenTable.tournament_id}
                    tournamentId={(fullscreenTable._tournamentData || fullscreenTable.tournament)?.tournament_type === 'mystery_bounty' ? fullscreenTable.tournament_id : null}
                    tableNumber={Number(fullscreenTable.table_number || fullscreenTable.number)} venueId={venueId} request={commanderFetch} />
            )}
            <InlineStyle css={`
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        button:hover { border-color: rgba(16, 84, 174,0.4) !important; }
        @keyframes pulse { from { transform: scale(1); opacity: 1; } to { transform: scale(1.08); opacity: 0.85; } }
      `} />

            {/* ── FULLSCREEN TABLE POPUP (lazy-loaded via TabletFleetPanels) ── */}
            {fullscreenTable && (
                <FullscreenTableChrome
                    key={JSON.stringify([venueId, fullscreenTable.id, fullscreenTable.table_number, fullscreenTable.tournament_id])}
                    roomStyle={background.current && background.current !== 'black-diamond' ? tabletRoomStyle(background.current) : undefined}
                    theme={background.theme}
                    venueName={venueName}
                    headerGameName={(() => {
                        const type = fullscreenTable._tournamentData?.game_type || fullscreenTable.tournament?.game_type || getTableGame(fullscreenTable)?.game_type || fullscreenTable.game_type;
                        return typeof type === 'string' && type.trim() ? getFullGameName(type) : '';
                    })()}
                    fullscreenTable={fullscreenTable}
                    lockedTable={lockedTable}
                    isTournamentTable={isTournamentTable}
                    haptic={haptic}
                    lockToTable={lockToTable}
                    setFullscreenTable={setFullscreenTable}
                    setShowPinModal={setShowPinModal}
                    setPinValue={setPinValue}
                    setPinError={setPinError}
                    callFloorId={callFloorId}
                    callFloorStatus={callFloorStatus}
                    callFloorSending={callFloorSending}
                    setCallFloorSending={setCallFloorSending}
                    setCallFloorStatus={setCallFloorStatus}
                    setCallFloorId={setCallFloorId}
                    prevTableNumRef={prevTableNumRef}
                    venueId={venueId}
                    commanderFetchFn={commanderFetch}
                    parseApiResponse={parseApiResponse}
                    broadcastChange={broadcastChange}
                    setToast={setToast}
                    trayBusy={trayBusy}
                    highHandModal={highHandModal}
                    hhBusy={hhBusy}
                    sendTrayFloorCall={sendTrayFloorCall}
                    sendTrayFoodRequest={sendTrayFoodRequest}
                    setHhPlayerName={setHhPlayerName}
                    setHhDescription={setHhDescription}
                    setHighHandModal={setHighHandModal}
                    showTournamentClock={showTournamentClock}
                    lockedTournamentId={lockedTournamentId}
                    setLockedTournamentId={setLockedTournamentId}
                    setShowTournamentClock={setShowTournamentClock}
                    shotClockCollapsed={shotClockCollapsed}
                    setShotClockCollapsed={setShotClockCollapsed}
                    toast={toast}
                    onPrintMoveSlip={handlePrintMoveSlip}
                    movingPlayer={movingPlayer}
                    setMovingPlayer={setMovingPlayer}
                    adjustTime={adjustTime}
                    onStacksSaved={() => {
                        broadcastChange('tournaments');
                        broadcastChange('tables');
                        fetchAll();
                    }}
                    renderTableVisual={renderTableVisual}
                />
            )}

            {quickPairMode !== null && (
                <TabletQuickPairModal
                    open={quickPairMode !== null}
                    initialMode={quickPairMode}
                    tables={tables}
                    venueId={venueId}
                    venueName={venueName}
                    displayStatus={displayStatus}
                    registryError={registryError}
                    claimingTable={claimingTable}
                    onClaimTable={claimTableForThisDevice}
                    onTakeoverOfflineTable={canManageFleet ? takeoverOfflineTable : null}
                    onReplaceActiveTable={canManageFleet ? replaceActiveTable : null}
                    onRedeemQrPairing={redeemQrPairingForThisDevice}
                    onRefreshStatus={refreshDisplayStatus}
                    onClose={closeQuickPairModal}
                />
            )}

            {showReadinessModal && (
                <FloorReadinessDiagnosticModal
                    open={showReadinessModal}
                    onClose={closeReadinessModal}
                    venueId={venueId}
                    onPingTable={canManageFleet ? pingTableTablet : null}
                />
            )}

            {showPairingQrSheet && (
                <FleetPairingQrSheetModal
                    open={showPairingQrSheet}
                    tables={tables}
                    venueId={venueId}
                    venueName={venueName}
                    onClose={closePairingQrSheet}
                    setToast={setToast}
                />
            )}

            {fleetToolsTab !== null && (
                <TabletKioskEnhancementsModal
                    open={fleetToolsTab !== null}
                    initialTab={fleetToolsTab}
                    venueId={venueId}
                    venueName={venueName}
                    tables={tables}
                    displayStatus={displayStatus}
                    fleetAlerts={fleetHealthAlerts}
                    assetTags={assetTags}
                    dimSchedule={dimSchedule}
                    onPingTable={canManageFleet ? pingTableTablet : null}
                    onRefreshStatus={refreshDisplayStatus}
                    onResyncFleet={canManageFleet ? handleResyncFleet : null}
                    onClose={() => setFleetToolsTab(null)}
                />
            )}

            {directiveModalTarget !== null && (
                <TableDirectiveModal
                    open={directiveModalTarget !== null}
                    initialTargetTable={directiveModalTarget === 'all' ? null : directiveModalTarget}
                    tables={tables}
                    activeDirectives={activeDirectives}
                    sending={sendingDirective}
                    dismissingId={dismissingDirectiveId}
                    onSendDirective={sendFloorDirective}
                    onDismissDirective={dismissFloorDirective}
                    onClose={closeDirectiveModal}
                />
            )}

            {(showPlayerMenu || tournamentNotice || restoreConfirm || seatScanner || addTimeModal || crossTableMoveFor || highHandModal || scanningTable || showPinModal) && (
                <TableTabletModals
                    haptic={haptic}
                    tables={tables}
                    showPlayerMenu={showPlayerMenu}
                    setShowPlayerMenu={setShowPlayerMenu}
                    playerActionLoading={playerActionLoading}
                    setMovingPlayer={setMovingPlayer}
                    setCrossTableMoveFor={setCrossTableMoveFor}
                    requestConfirm={requestConfirm}
                    bustTournamentPlayer={bustTournamentPlayer}
                    rebuyTournamentPlayer={rebuyTournamentPlayer}
                    addonTournamentPlayer={addonTournamentPlayer}
                    restoreTournamentEntry={restoreTournamentEntry}
                    updateTournamentChipCount={updateTournamentChipCount}
                    onVerifyTournamentPlayer={handleVerifyFromPlayerMenu}
                    onMarkAbsentTournamentPlayer={handleMarkAbsentFromPlayerMenu}
                    runnerRequests={runnerRequestsByTable[activeModalTableNum] || []}
                    onCompleteRunnerRequest={handleCompleteRunnerRequest}
                    runnerActionId={runnerActionId}
                    removePlayer={removePlayer}
                    callSessionAction={callSessionAction}
                    onUpdateCashChipCount={updateCashChipCount}
                    fetchAll={fetchAll}
                    setToast={setToast}
                    lastBustedEntry={lastBustedEntry}
                    chipCountInput={chipCountInput}
                    setChipCountInput={setChipCountInput}
                    setAddTimeMinutes={setAddTimeMinutes}
                    setAddTimeModal={openAddTimeModal}
                    tournamentNotice={tournamentNotice}
                    setTournamentNotice={setTournamentNotice}
                    restoreConfirm={restoreConfirm}
                    setRestoreConfirm={setRestoreConfirm}
                    seatScanner={seatScanner}
                    seatScannerVideoRef={seatScannerVideoRef}
                    seatCameraFacing={seatCameraFacing}
                    onToggleSeatCamera={toggleSeatCamera}
                    manualSeatCode={manualSeatCode}
                    setManualSeatCode={setManualSeatCode}
                    handleSeatScan={handleSeatScan}
                    seatSubmitRef={seatSubmitRef}
                    seatCamera={seatCamera}
                    onRetrySeatCamera={retrySeatCamera}
                    seatScanError={seatScanError}
                    seatScanBusy={seatScanBusy}
                    closeSeatScanner={closeSeatScanner}
                    addTimeModal={addTimeModal}
                    addTimeMinutes={addTimeMinutes}
                    submitAddTimeModal={submitAddTimeModal}
                    crossTableMoveFor={crossTableMoveFor}
                    moveTournamentPlayer={moveTournamentPlayer}
                    highHandModal={highHandModal}
                    setHighHandModal={setHighHandModal}
                    hhPlayerName={hhPlayerName}
                    setHhPlayerName={setHhPlayerName}
                    hhDescription={hhDescription}
                    setHhDescription={setHhDescription}
                    hhBusy={hhBusy}
                    submitTrayHighHand={submitTrayHighHand}
                    scanningTable={scanningTable}
                    closeDealerScan={closeDealerScan}
                    scanResult={scanResult}
                    scanError={scanError}
                    scanCameraActive={scanCameraActive}
                    videoRef={videoRef}
                    streamRef={streamRef}
                    stopDealerCamera={stopDealerCamera}
                    startDealerCamera={startDealerCamera}
                    dealerCameraFacing={dealerCameraFacing}
                    onToggleDealerCamera={toggleDealerCamera}
                    dealerTorchSupported={dealerTorchSupported}
                    dealerTorchOn={dealerTorchOn}
                    onToggleDealerTorch={toggleDealerTorch}
                    dealerCameraPaused={dealerCameraPaused}
                    onUndoDealerPush={handleUndoDealerPush}
                    undoingDealerPush={undoingDealerPush}
                    manualDealerCode={manualDealerCode}
                    setManualDealerCode={setManualDealerCode}
                    handleDealerScan={handleDealerScan}
                    dealerScanSubmitting={dealerScanSubmitting}
                    showPinModal={showPinModal}
                    setShowPinModal={setShowPinModal}
                    pinValue={pinValue}
                    setPinValue={setPinValue}
                    pinError={pinError}
                    setPinError={setPinError}
                    pinLoading={pinLoading}
                    handleUnlockAttempt={handleUnlockAttempt}
                />
            )}
            <ConfirmDialog />
        </>
    );

    if (isTableScreenActive) {
        const lockedTableNum = Number(lockedTable || fullscreenTable?.table_number || fullscreenTable?.number || 0);
        const dimOpacity = dimLevel === 50 ? 0.45 : dimLevel === 75 ? 0.22 : 0;
        return (
            <TabletKioskErrorBoundary>
            <div
                data-kiosk-locked={lockedTable ? 'true' : 'false'}
                style={{
                    minHeight: '100dvh',
                    width: '100%',
                    userSelect: 'none',
                    WebkitUserSelect: 'none',
                    WebkitTouchCallout: 'none',
                    overscrollBehavior: 'none',
                    touchAction: 'manipulation',
                }}
            >
                <SEOHead title="Commander - Table Tablets" description="Dealer tablet view for all tables." noindex={true} />
                <Head>
                    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
                </Head>
                {lockedTable && !fullscreenTable && (
                    <div data-dark-surface="true" style={{ position: 'fixed', inset: 0, zIndex: 9998, display: 'grid', placeItems: 'center', background: '#061321', color: '#F2F7FF' }}>
                        <div>
                            {loading ? <p role="status">Loading Tables</p> : (
                                <LoadError message={loadError || 'Table Is Unavailable In This Room'} onRetry={() => fetchAll()} />
                            )}
                            <SatinButton variant="secondary" size="lg" onClick={() => { setPinValue(''); setPinError(''); setShowPinModal(true); }}>Unlock</SatinButton>
                        </div>
                    </div>
                )}
                {sharedOverlays}
                {/* Local Glare Dimmer Mask */}
                {dimOpacity > 0 && (
                    <div
                        data-testid="tablet-glare-dimmer-mask"
                        aria-hidden="true"
                        style={{
                            position: 'fixed',
                            inset: 0,
                            zIndex: 2147482000,
                            background: `rgba(0, 0, 0, ${dimOpacity})`,
                            pointerEvents: 'none',
                        }}
                    />
                )}
                {/* Compact Glare Dimmer + Offline Queue Pill on Locked Table */}
                {lockedTable && (
                    <div style={{ position: 'fixed', bottom: 12, left: 12, zIndex: 2147482500, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <SatinButton
                            variant="ghost"
                            size="sm"
                            data-testid="tablet-glare-dimmer-btn"
                            onClick={() => {
                                const next = dimLevel === 100 ? 75 : dimLevel === 75 ? 50 : 100;
                                setDimLevel(writeTabletDimLevel(next));
                            }}
                            style={{ minHeight: 36, fontSize: 11, fontWeight: 700, background: 'rgba(6, 19, 33, 0.85)', border: '1px solid #2A4560' }}
                        >
                            Dim {dimLevel}%
                        </SatinButton>
                        {nfcReady && (
                            <span
                                data-testid="locked-nfc-ready-pill"
                                style={{
                                    padding: '6px 10px',
                                    borderRadius: 999,
                                    fontSize: 11,
                                    fontWeight: 800,
                                    background: 'rgba(6, 19, 33, 0.88)',
                                    border: '1px solid #1054AE',
                                    color: '#F2F7FF',
                                }}
                            >
                                NFC Ready
                            </span>
                        )}
                        {offlineQueueCount > 0 && (
                            <SatinButton
                                variant="primary"
                                size="sm"
                                data-testid="locked-offline-queue-pill"
                                onClick={() => {
                                    let items = [];
                                    try {
                                        const listed = listPendingActions(venueId);
                                        items = Array.isArray(listed) ? listed : [];
                                    } catch {
                                        items = [];
                                    }
                                    setOfflineQueueItems(items);
                                    setOfflineQueueDrawerOpen((v) => !v);
                                }}
                                style={{
                                    minHeight: 34,
                                    borderRadius: 999,
                                    fontSize: 11,
                                    fontWeight: 800,
                                }}
                            >
                                {offlineQueueCount} Queued Offline
                            </SatinButton>
                        )}
                    </div>
                )}
                {!lockedTable && offlineQueueCount > 0 && (
                    <div style={{ position: 'fixed', bottom: 12, left: 12, zIndex: 2147482799 }}>
                        <SatinButton
                            variant="primary"
                            size="sm"
                            data-testid="unlocked-offline-queue-pill"
                            onClick={() => {
                                let items = [];
                                try {
                                    const listed = listPendingActions(venueId);
                                    items = Array.isArray(listed) ? listed : [];
                                } catch {
                                    items = [];
                                }
                                setOfflineQueueItems(items);
                                setOfflineQueueDrawerOpen((v) => !v);
                            }}
                            style={{ minHeight: 34, borderRadius: 999, fontSize: 11, fontWeight: 800 }}
                        >
                            {offlineQueueCount} Queued Offline
                        </SatinButton>
                    </div>
                )}
                {/* Offline Queue & Conflict Drawer */}
                {offlineQueueDrawerOpen && (
                    <div
                        role="region"
                        aria-label="Offline Queue Log"
                        data-testid="offline-queue-drawer"
                        style={{
                            position: 'fixed',
                            bottom: 58,
                            left: 12,
                            zIndex: 2147482800,
                            width: 320,
                            maxWidth: 'calc(100vw - 24px)',
                            padding: 12,
                            borderRadius: 12,
                            background: '#0A1829',
                            border: '2px solid #1054AE',
                            color: '#F2F7FF',
                            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.65)',
                        }}
                    >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 6 }}>
                            <span style={{ fontSize: 12, fontWeight: 800 }}>Offline Queue &amp; Sync Log ({offlineQueueItems.length})</span>
                            <div style={{ display: 'flex', gap: 6 }}>
                                {offlineQueueItems.length > 0 && (
                                    <SatinButton
                                        variant="primary"
                                        size="sm"
                                        disabled={retryingOfflineQueue}
                                        data-testid="offline-queue-retry-now-btn"
                                        onClick={async () => {
                                            if (retryingOfflineQueue || !venueId) return;
                                            setRetryingOfflineQueue(true);
                                            try {
                                                for (const item of offlineQueueItems) {
                                                    if (item?.id) await retryPendingAction(venueId, item.id).catch(() => {});
                                                }
                                                const remaining = listPendingActions(venueId);
                                                const safeList = Array.isArray(remaining) ? remaining : [];
                                                setOfflineQueueItems(safeList);
                                                setOfflineQueueCount(safeList.length);
                                            } finally {
                                                setRetryingOfflineQueue(false);
                                            }
                                        }}
                                        style={{ minHeight: 30, fontSize: 11 }}
                                    >
                                        {retryingOfflineQueue ? 'Retrying...' : 'Retry Now'}
                                    </SatinButton>
                                )}
                                <SatinButton variant="ghost" size="sm" onClick={() => setOfflineQueueDrawerOpen(false)} style={{ minHeight: 30, fontSize: 11 }}>
                                    Close
                                </SatinButton>
                            </div>
                        </div>
                        {offlineQueueItems.length === 0 ? (
                            <div style={{ fontSize: 11, color: '#BDD0E2' }}>All Offline Actions Synced.</div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 180, overflowY: 'auto' }}>
                                {offlineQueueItems.map((it, idx) => (
                                    <div key={it.id || idx} style={{ padding: '6px 8px', borderRadius: 8, background: '#061220', border: '1px solid #2A4560', fontSize: 11, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                        <div style={{ minWidth: 0 }}>
                                            <div style={{ fontWeight: 700, color: '#F2F7FF' }}>{it.label || it.type || 'Queued Action'}</div>
                                            <div style={{ color: it.lastError ? '#FCA5A5' : '#BDD0E2' }}>
                                                {it.lastError ? `Error: ${it.lastError}` : 'Waiting For Connection'}
                                            </div>
                                        </div>
                                        {it.id && (
                                            <SatinButton
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => {
                                                    removePendingAction(venueId, it.id);
                                                    const remaining = listPendingActions(venueId);
                                                    const safeList = Array.isArray(remaining) ? remaining : [];
                                                    setOfflineQueueItems(safeList);
                                                    setOfflineQueueCount(safeList.length);
                                                }}
                                                style={{ minHeight: 28, fontSize: 11, flexShrink: 0 }}
                                            >
                                                Discard
                                            </SatinButton>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
                {/* Outgoing Dealer Next Table / Break Flash */}
                {outgoingNextFlash && (
                    <div
                        role="status"
                        data-testid="outgoing-dealer-next-banner"
                        style={{
                            position: 'fixed',
                            top: 64,
                            left: '50%',
                            transform: 'translateX(-50%)',
                            zIndex: 2147482800,
                            padding: '10px 18px',
                            borderRadius: 12,
                            background: '#1054AE',
                            border: '2px solid #F2F7FF',
                            color: '#F2F7FF',
                            fontSize: 14,
                            fontWeight: 900,
                            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.6)',
                        }}
                    >
                        Outgoing: {outgoingNextFlash.dealerName} → Next: {outgoingNextFlash.nextLabel}
                    </div>
                )}
                {/* Unclocked-In Dealer 1-Tap Clock-In Prompt */}
                {unclockedDealerPrompt && (
                    <div
                        role="status"
                        data-testid="unclocked-dealer-banner"
                        style={{
                            position: 'fixed',
                            top: 14,
                            left: '50%',
                            transform: 'translateX(-50%)',
                            zIndex: 2147482800,
                            padding: '10px 14px',
                            borderRadius: 12,
                            background: '#0A1829',
                            border: '2px solid #1054AE',
                            color: '#F2F7FF',
                            fontSize: 13,
                            fontWeight: 700,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.6)',
                        }}
                    >
                        <span>{unclockedDealerPrompt.dealer_name} Is Not Clocked In Yet.</span>
                        <SatinButton
                            variant="primary"
                            size="sm"
                            disabled={clockingInDealer}
                            data-testid="unclocked-dealer-clock-in-btn"
                            onClick={async () => {
                                if (clockingInDealer || !venueId) return;
                                setClockingInDealer(true);
                                try {
                                    const res = await commanderFetch('/api/commander/time-clock', {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({
                                            venue_id: venueId,
                                            staff_id: unclockedDealerPrompt.staff_id,
                                            action: 'clock_in',
                                        }),
                                    });
                                    const json = await parseApiResponse(res);
                                    if (res.ok && json.success) {
                                        setToast({ type: 'success', text: `${unclockedDealerPrompt.dealer_name} Clocked In` });
                                        setUnclockedDealerPrompt(null);
                                    } else {
                                        setToast({ type: 'error', text: apiError(json, 'Could Not Clock In Dealer') });
                                    }
                                } catch {
                                    setToast({ type: 'error', text: 'Network Error Clocking In Dealer' });
                                } finally {
                                    setClockingInDealer(false);
                                }
                            }}
                            style={{ minHeight: 36 }}
                        >
                            {clockingInDealer ? 'Clocking In...' : 'Clock In Now'}
                        </SatinButton>
                        <SatinButton variant="ghost" size="sm" onClick={() => setUnclockedDealerPrompt(null)} style={{ minHeight: 36 }}>
                            Dismiss
                        </SatinButton>
                    </div>
                )}
                {/* Portrait Orientation Guard */}
                {portraitWarning && lockedTable && (
                    <div
                        role="status"
                        data-testid="tablet-portrait-orientation-guard"
                        style={{
                            position: 'fixed',
                            bottom: 12,
                            right: 12,
                            zIndex: 2147482600,
                            padding: '8px 12px',
                            borderRadius: 10,
                            background: 'rgba(10, 24, 41, 0.94)',
                            border: '1px solid #1054AE',
                            color: '#F2F7FF',
                            fontSize: 12,
                            fontWeight: 700,
                        }}
                    >
                        Rotate Tablet To Landscape For Best Table View
                    </div>
                )}
                {idleScreenSaverActive && lockedTable && (
                    <div
                        role="button"
                        tabIndex={0}
                        data-testid="tablet-idle-screensaver"
                        onClick={() => setIdleScreenSaverActive(false)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setIdleScreenSaverActive(false);
                            }
                        }}
                        style={{
                            position: 'fixed',
                            inset: 0,
                            zIndex: 2147483000,
                            background: 'rgba(2, 6, 12, 0.94)',
                            color: '#BDD0E2',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 10,
                            cursor: 'pointer',
                        }}
                    >
                        <span style={{ fontSize: 32, fontWeight: 900, letterSpacing: 1.5, color: '#F2F7FF' }}>
                            Table {lockedTableNum || ''}
                        </span>
                        <span style={{ fontSize: 14, fontWeight: 700, color: '#9FB3C8' }}>
                            Table Closed · Tap Anywhere To Wake
                        </span>
                    </div>
                )}
            </div>
            </TabletKioskErrorBoundary>
        );
    }

    return (
        <CommanderLayout title="Table Tablets | Commander" backHref="/commander/dashboard?card=floor">
            <SEOHead title="Commander - Table Tablets" description="Dealer tablet view for all tables." noindex={true} />
            <div style={{ minHeight: '100vh', background: '#061321', color: '#F2F7FF', fontFamily: 'var(--sd-type, system-ui, -apple-system, sans-serif)' }}>
                <div style={{ maxWidth: 1200, margin: '0 auto', padding: '16px' }}>

                    {/* Header */}
                    <PageBar
                        title="Table Tablets"
                        summary="Assign This Tablet To An Open Table With One Tap Or Scan Its Pairing QR Code. Once Assigned, This Device Enters Full Screen And Locks With Manager PIN."
                        status={loading ? 'Loading Tables' : loadError ? 'Tables Unavailable' : `${tables.length} Tables · ${activeTables.length} Active`}
                        style={{ marginBottom: 16 }}
                    >
                        <nav aria-label="Tablet Management" className="tt-menu">
                            <SatinButton
                                variant="primary"
                                size="lg"
                                onClick={() => setQuickPairMode('pick')}
                                data-testid="open-quick-pair-btn"
                                style={{ minHeight: 44 }}
                            >
                                Assign This Tablet
                            </SatinButton>
                            <SatinButton
                                variant="secondary"
                                size="lg"
                                onClick={() => setQuickPairMode('qr')}
                                data-testid="open-qr-scanner-btn"
                                style={{ minHeight: 44 }}
                            >
                                Scan Table QR
                            </SatinButton>
                            <SatinButton variant={showAssignPanel ? 'secondary' : 'primary'} size="lg"
                                pressed={!showAssignPanel} onClick={() => setShowAssignPanel(false)}>Live Tables</SatinButton>
                            <SatinButton variant={showAssignPanel ? 'primary' : 'secondary'} size="lg"
                                aria-expanded={showAssignPanel} onClick={() => setShowAssignPanel(!showAssignPanel)}>Tablet Assignment</SatinButton>
                            {canManageFleet && (
                                <>
                                    <SatinButton
                                        variant="secondary"
                                        size="md"
                                        onClick={() => setDirectiveModalTarget('all')}
                                        style={{ minHeight: 44 }}
                                    >
                                        Send Directive
                                        {totalPendingDirectiveAcks > 0 && (
                                            <span style={{
                                                marginLeft: 4, padding: '1px 7px', borderRadius: 999,
                                                background: '#061321', border: '1px solid #1054AE',
                                                color: '#F2F7FF', fontSize: 11, fontWeight: 800,
                                            }}>
                                                {totalPendingDirectiveAcks}
                                            </span>
                                        )}
                                    </SatinButton>
                                    <SatinButton
                                        variant="secondary"
                                        size="md"
                                        onClick={() => setShowPairingQrSheet(true)}
                                        data-testid="open-pairing-qr-sheet-btn"
                                        style={{ minHeight: 44 }}
                                    >
                                        Pairing QR Sheet
                                    </SatinButton>
                                    <SatinButton
                                        variant="secondary"
                                        size="md"
                                        disabled={Boolean(powerModeBusy)}
                                        onClick={() => handleFleetPowerMode('dim')}
                                        data-testid="fleet-dim-idle-btn"
                                        style={{ minHeight: 44 }}
                                    >
                                        {powerModeBusy === 'dim' ? 'Dimming...' : 'Dim Idle'}
                                    </SatinButton>
                                    <SatinButton
                                        variant="secondary"
                                        size="md"
                                        disabled={Boolean(powerModeBusy)}
                                        onClick={() => handleFleetPowerMode('wake')}
                                        data-testid="fleet-wake-all-btn"
                                        style={{ minHeight: 44 }}
                                    >
                                        {powerModeBusy === 'wake' ? 'Waking...' : 'Wake All'}
                                    </SatinButton>
                                    <SatinButton
                                        variant="secondary"
                                        size="md"
                                        disabled={resyncingFleet}
                                        onClick={() => handleResyncFleet(null)}
                                        data-testid="fleet-resync-nav-btn"
                                        style={{ minHeight: 44 }}
                                    >
                                        {resyncingFleet ? 'Re-Syncing...' : 'Re-Sync Fleet'}
                                    </SatinButton>
                                    <SatinButton
                                        variant="secondary"
                                        size="md"
                                        onClick={() => setFleetToolsTab('roll_call')}
                                        data-testid="fleet-tools-nav-btn"
                                        style={{ minHeight: 44 }}
                                    >
                                        Fleet Tools
                                    </SatinButton>
                                </>
                            )}
                            <SatinButton
                                variant="secondary"
                                size="md"
                                onClick={() => setShowReadinessModal(true)}
                                style={{ minHeight: 44 }}
                            >
                                Test Floor Readiness
                            </SatinButton>
                            {canUnpair && !lockedTable && (
                                <SatinButton variant={showBackgrounds ? 'primary' : 'secondary'} size="lg"
                                    aria-expanded={showBackgrounds} onClick={() => setShowBackgrounds(!showBackgrounds)}>
                                    Table Designs
                                </SatinButton>
                            )}
                        </nav>
                    </PageBar>

                    {/* Duplicate-Tab Guard Banner */}
                    {duplicateTabActive && (
                        <div
                            role="alert"
                            data-testid="duplicate-tab-banner"
                            style={{
                                marginBottom: 12,
                                padding: '10px 14px',
                                borderRadius: 10,
                                background: 'rgba(16, 84, 174, 0.2)',
                                border: '1px solid rgba(16, 84, 174, 0.6)',
                                color: '#F2F7FF',
                                fontSize: 13,
                                fontWeight: 700,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 10,
                                flexWrap: 'wrap',
                            }}
                        >
                            <span>Another Table Tablet Tab Is Open On This Device - Close Extra Tabs To Avoid Camera Conflicts.</span>
                            <SatinButton
                                variant="secondary"
                                size="sm"
                                onClick={() => tabGuardRef.current?.takeOverTab?.()}
                                style={{ minHeight: 40 }}
                            >
                                Use This Tab
                            </SatinButton>
                        </div>
                    )}

                    {/* iPadOS Safari Add-To-Home-Screen Kiosk Hint */}
                    {showIpadPwaHint && (
                        <div
                            role="status"
                            data-testid="ipad-pwa-install-hint"
                            style={{
                                marginBottom: 12,
                                padding: '10px 14px',
                                borderRadius: 10,
                                background: 'rgba(16, 84, 174, 0.18)',
                                border: '1px solid rgba(16, 84, 174, 0.55)',
                                color: '#F2F7FF',
                                fontSize: 13,
                                fontWeight: 700,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 10,
                                flexWrap: 'wrap',
                            }}
                        >
                            <span>For True Full-Screen Mode Without The Safari Address Bar, Tap Share Then Add To Home Screen.</span>
                            <SatinButton
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                    setShowIpadPwaHint(false);
                                    try { sessionStorage.setItem(IPAD_PWA_HINT_DISMISSED_KEY, '1'); } catch { /* ignore */ }
                                }}
                                style={{ minHeight: 40 }}
                            >
                                Dismiss
                            </SatinButton>
                        </div>
                    )}

                    {/* Proactive Low-Battery, Weak Charger, Unplugged Cord, Stale Version & Offline Fleet Alert Strip */}
                    {(fleetHealthAlerts.lowBattery.length > 0 || fleetHealthAlerts.weakCharger?.length > 0 || fleetHealthAlerts.offline.length > 0 || fleetHealthAlerts.unplugged.length > 0 || fleetHealthAlerts.staleVersion.length > 0) && (
                        <div
                            role="status"
                            data-testid="fleet-health-alert-strip"
                            style={{
                                marginBottom: 12,
                                padding: '10px 14px',
                                borderRadius: 10,
                                background: 'rgba(239, 68, 68, 0.16)',
                                border: '1px solid rgba(248, 113, 113, 0.55)',
                                color: '#FCA5A5',
                                fontSize: 12,
                                fontWeight: 700,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 10,
                                flexWrap: 'wrap',
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                {fleetHealthAlerts.lowBattery.length > 0 && (
                                    <span>
                                        Low Battery: {fleetHealthAlerts.lowBattery.map((item) => `Table ${item.tableNumber} (${item.batteryPct}%)`).join(', ')}
                                    </span>
                                )}
                                {fleetHealthAlerts.weakCharger?.length > 0 && (
                                    <span>
                                        Weak Charger: {fleetHealthAlerts.weakCharger.map((item) => `Table ${item.tableNumber}${item.assetTag ? ` (${item.assetTag})` : ''}`).join(', ')}
                                    </span>
                                )}
                                {fleetHealthAlerts.unplugged.length > 0 && (
                                    <span>
                                        Unplugged: {fleetHealthAlerts.unplugged.map((item) => `Table ${item.tableNumber}`).join(', ')}
                                    </span>
                                )}
                                {fleetHealthAlerts.offline.length > 0 && (
                                    <span>
                                        Offline Tablets: {fleetHealthAlerts.offline.map((item) => `Table ${item.tableNumber}`).join(', ')}
                                    </span>
                                )}
                                {fleetHealthAlerts.staleVersion.length > 0 && (
                                    <span>
                                        Update Available: {fleetHealthAlerts.staleVersion.map((item) => `Table ${item.tableNumber}`).join(', ')}
                                    </span>
                                )}
                            </div>
                            {canManageFleet && (
                                <SatinButton
                                    variant="secondary"
                                    size="sm"
                                    disabled={resyncingFleet}
                                    data-testid="fleet-resync-all-btn"
                                    onClick={() => handleResyncFleet(null)}
                                    style={{ minHeight: 40 }}
                                >
                                    {resyncingFleet ? 'Re-Syncing...' : 'Re-Sync All Tablets'}
                                </SatinButton>
                            )}
                        </div>
                    )}
                    {canUnpair && !lockedTable && showBackgrounds && (
                        <BackgroundPicker key={venueId} {...background} close={() => setShowBackgrounds(false)} />
                    )}

                    {toast && !fullscreenTable && (
                        <div
                            role="status"
                            style={{
                                marginBottom: 12,
                                padding: '10px 14px',
                                borderRadius: 10,
                                fontSize: 13,
                                fontWeight: 700,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 10,
                                flexWrap: 'wrap',
                                background: toast.type === 'error' ? 'rgba(239, 68, 68, 0.18)' : 'rgba(16, 84, 174, 0.16)',
                                border: `1px solid ${toast.type === 'error' ? 'rgba(248, 113, 113, 0.55)' : 'rgba(16, 84, 174, 0.5)'}`,
                                color: toast.type === 'error' ? '#FCA5A5' : '#F2F7FF',
                            }}
                        >
                            <span>{toast.text}</span>
                            {toast.moveSlip && (
                                <SatinButton
                                    variant="secondary"
                                    size="sm"
                                    data-testid="print-move-slip-btn"
                                    onClick={() => handlePrintMoveSlip(toast.moveSlip)}
                                    style={{ minHeight: 36 }}
                                >
                                    <Printer size={14} aria-hidden="true" /> Print Move Slip
                                </SatinButton>
                            )}
                        </div>
                    )}

                    <FloorDataStatus lastGood={lastGood} onRetry={() => fetchAll()} />
                    <FloorWriteRecoveryBanner
                        state={writeRecovery.state}
                        onRetry={retryInterruptedWrite}
                        onDismiss={writeRecovery.dismiss}
                    />
                    {loadError && (
                        <LoadError message={loadError} onRetry={() => fetchAll()} />
                    )}

                    {/* ── Tablet Assignment & Fleet Panel (lazy body via TabletFleetPanels) ── */}
                    {showAssignPanel && (
                        <SatinPanel depth="raised" style={{ marginBottom: 16, overflow: 'hidden' }}>
                            <TabletFleetPanels
                                tables={tables}
                                venueId={venueId}
                                displayStatus={displayStatus}
                                registryError={registryError}
                                focusTableId={focusTableId}
                                copiedTable={copiedTable}
                                canUnpair={canUnpair}
                                canManageFleet={canManageFleet}
                                pingTimestamps={pingTimestamps}
                                pingingTable={pingingTable}
                                activeDirectives={activeDirectives}
                                claimingTable={claimingTable}
                                onClaimTable={claimTableForThisDevice}
                                onOpenQrScanner={openQrScannerModal}
                                onCopyUrl={copyTabletUrl}
                                onRefreshStatus={refreshDisplayStatus}
                                onRevokeDevice={revokeDeviceTablet}
                                onRevokeTable={revokeTableTablets}
                                onUnpairAll={unpairAllTablets}
                                onPingTablet={pingTableTablet}
                                onReassignTablet={reassignTableTablet}
                                onOpenDirective={canManageFleet ? openDirectiveForTable : null}
                                setToast={setToast}
                            />
                        </SatinPanel>
                    )}

                    {loading ? (
                        <div style={{ padding: '80px 0', textAlign: 'center' }}>
                            <Loader2 size={32} color="#1054AE" style={{ animation: 'spin 1s linear infinite' }} />
                        </div>
                    ) : tables.length === 0 ? (
                        <SatinPanel depth="raised" style={{ padding: 40, textAlign: 'center' }}>

                            <p style={{ color: '#9FB3C8', marginBottom: 16 }}>No Tables Configured</p>
                            <SatinButton
                                variant="primary"
                                size="lg"
                                onClick={() => router.push('/commander/tables')}
                                style={{ minHeight: 44 }}
                            >
                                Go To Tables & Floor
                            </SatinButton>
                        </SatinPanel>
                    ) : (
                        <>
                            {/* ACTIVE TOURNAMENT TABLES - amber section */}
                            {activeTournamentTables.length > 0 && (
                                <>
                                    <h2 style={{ fontSize: 15, fontWeight: 700, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 6px', display: 'flex', alignItems: 'center', gap: 8 }}>
                                        Tournament Tables ({activeTournamentTables.length})
                                    </h2>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(510px, 100%), 1fr))', gap: 18, marginBottom: 22 }}>
                                        {activeTournamentTables.map(table => {
                                            const tNum = table.table_number || table.number;
                                            const maxSeats = table.max_seats || 9;
                                            const game = getTableGame(table);
                                            const seatedCount = getSeatedCount(table);

                                            return (
                                                <div key={table.id || tNum}
                                                    data-dark-surface="true"
                                                    onClick={() => openTableFullscreen(table)}
                                                    style={{
                                                        background: 'var(--sd-navy)', boxShadow: 'var(--sd-panel-depth)', border: '1px solid #527698', borderRadius: 16,
                                                        cursor: 'pointer', overflow: 'hidden', transition: 'border-color 0.2s, transform 0.2s' }}>

                                                    {/* Tournament table heading */}
                                                    <div className={`${tableHeading.heading} ${tableHeading.tablet}`} style={{ padding: '6px 12px' }}>
                                                        <div>
                                                            <div style={{ fontSize: 18, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}>
                                                                {table.tournament?.name || 'Tournament'}
                                                            </div>
                                                            <div style={{ fontSize: 14, opacity: 0.9 }}>
                                                                Table {tNum} · {table.tournament?.buyin_amount > 0 ? `$${table.tournament.buyin_amount}${table.tournament.buyin_fee ? `+$${table.tournament.buyin_fee}` : ''}  Buy-In` : 'Freeroll'} · {maxSeats}-Max
                                                            </div>
                                                        </div>
                                                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 16, fontWeight: 700 }}>
                                                                {seatedCount}/{maxSeats} Seated
                                                            </div>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                                                <div style={{ width: 8, height: 8, borderRadius: '50%', background: '#fff', animation: 'pulse 2s infinite' }} />
                                                                <span style={{ fontSize: 11, fontWeight: 700, opacity: 0.9 }}>TOURNAMENT</span>
                                                            </div>
                                                            {pendingDirectivesByTable[tNum] > 0 && (
                                                                <span style={{
                                                                    marginTop: 2, padding: '2px 7px', borderRadius: 999,
                                                                    background: '#061321', border: '1px solid #1054AE',
                                                                    color: '#F2F7FF', fontSize: 10, fontWeight: 800,
                                                                    display: 'inline-flex', alignItems: 'center', gap: 4,
                                                                }}>
                                                                    {pendingDirectivesByTable[tNum]} Pending
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>

                                                    {/* Table visual */}
                                                    <div style={{ padding: '4px 8px 6px' }}>
                                                        {renderTableVisual(table)}
                                                    </div>
                                                    {renderCardTelemetryStrip(tNum)}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </>
                            )}

                            {/* ACTIVE CASH TABLES - expanded cards with full table visual */}
                            {activeCashTables.length > 0 && (
                                <>
                                    <h2 style={{ fontSize: 14, fontWeight: 700, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 12px', display: 'flex', alignItems: 'center', gap: 8 }}>
                                        Active Cash Tables ({activeCashTables.length})
                                    </h2>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(380px, 100%), 1fr))', gap: 18, marginBottom: 24 }}>
                                        {activeCashTables.map(table => {
                                            const tNum = table.table_number || table.number;
                                            const maxSeats = table.max_seats || 9;
                                            const game = getTableGame(table);
                                            const seatedCount = getSeatedCount(table);

                                            return (
                                                <div key={table.id || tNum}
                                                    data-dark-surface="true"
                                                    onClick={() => openTableFullscreen(table)}
                                                    style={{
                                                        background: 'var(--sd-navy)', boxShadow: 'var(--sd-panel-depth)', border: '1px solid #527698', borderRadius: 16,
                                                        cursor: 'pointer', overflow: 'hidden', transition: 'border-color 0.2s, transform 0.2s' }}>

                                                    {/* Table header - game info bar */}
                                                    <div className={`${tableHeading.heading} ${tableHeading.tablet}`} style={{ padding: '12px 16px' }}>
                                                        <div>
                                                            <div style={{ fontSize: 16, fontWeight: 800 }}>
                                                                {formatStakes(game?.stakes || table.stakes)} {getFullGameName(game?.game_type || table.game_type)}
                                                            </div>
                                                            <div style={{ fontSize: 13, opacity: 0.9 }}>
                                                                Table {tNum}{table.table_name && table.table_name !== `Table ${tNum}` ? ` · ${table.table_name}` : ''} · {maxSeats}-Max
                                                            </div>
                                                        </div>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                                            {pendingDirectivesByTable[tNum] > 0 && (
                                                                <span style={{
                                                                    padding: '3px 8px', borderRadius: 999, fontSize: 11, fontWeight: 800,
                                                                    background: '#061321', border: '1px solid #1054AE', color: '#F2F7FF',
                                                                    display: 'inline-flex', alignItems: 'center', gap: 4,
                                                                }}>
                                                                    {pendingDirectivesByTable[tNum]} Pending
                                                                </span>
                                                            )}
                                                            <SatinButton
                                                                variant="secondary"
                                                                size="sm"
                                                                onClick={(e) => { e.stopPropagation(); openDealerScan(tNum); }}
                                                                style={{ minHeight: 44 }}
                                                                title="Scan Dealer QR Code"
                                                            >
                                                                Dealer
                                                            </SatinButton>
                                                            <span style={{
                                                                padding: '4px 10px', borderRadius: 20, fontSize: 11, fontWeight: 700,
                                                                background: 'rgba(255,255,255,0.2)', textTransform: 'uppercase',
                                                                display: 'flex', alignItems: 'center', gap: 4 }}>
                                                                {seatedCount}/{maxSeats} Seated
                                                            </span>

                                                        </div>
                                                    </div>

                                                    {/* Full poker table visualization */}
                                                    {renderTableVisual(table, false)}
                                                    {renderCardTelemetryStrip(tNum)}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </>
                            )}

                            {/* IDLE TABLES - compact grid */}
                            {idleTables.length > 0 && (
                                <>
                                    <h2 style={{ fontSize: 14, fontWeight: 700, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 12px', display: 'flex', alignItems: 'center', gap: 8 }}>
                                        Available Tables ({idleTables.length})
                                    </h2>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(215px, 100%), 1fr))', gap: 8 }}>
                                        {idleTables.map(table => {
                                            const tNum = table.table_number || table.number;
                                            const maxSeats = table.max_seats || 9;
                                            const statusCfg = STATUS_BADGE[table.status] || STATUS_BADGE.available;
                                            return (
                                                <SatinButton
                                                    variant="card"
                                                    key={table.id || tNum}
                                                    onClick={() => openTableFullscreen(table)}
                                                    style={{
                                                        width: '100%', minHeight: 44, padding: '14px 12px', textAlign: 'left',
                                                        display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'stretch',
                                                    }}
                                                >
                                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                                                        <FloorTableNumber number={tNum} />
                                                        <span style={{
                                                            fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 6,
                                                            background: `${statusCfg.bg}20`, color: statusCfg.bg }}>
                                                            {statusCfg.label}
                                                        </span>
                                                    </div>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#9FB3C8' }}>
                                                        {maxSeats} Seats
                                                        {table.table_name && table.table_name !== `Table ${tNum}` && (
                                                            <span>- {table.table_name}</span>
                                                        )}
                                                    </div>
                                                    {(() => {
                                                        const tel = summarizeTableTelemetry(displayStatus?.[tNum]);
                                                        if (!tel) return null;
                                                        return (
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                                                                {tel.lowBattery ? (
                                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 6px', borderRadius: 999, fontSize: 10, fontWeight: 800, background: 'rgba(239,68,68,0.2)', border: '1px solid rgba(248,113,113,0.65)', color: '#FCA5A5' }}>
                                                                        <BatteryLow size={10} aria-hidden="true" /> {tel.pct !== null ? `${tel.pct}% Low` : 'Low'}
                                                                    </span>
                                                                ) : tel.pct !== null ? (
                                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: 'rgba(16,84,174,0.14)', border: '1px solid rgba(16,84,174,0.4)', color: '#BDD0E2' }}>
                                                                        {tel.charging ? <BatteryCharging size={10} aria-hidden="true" /> : <Battery size={10} aria-hidden="true" />}
                                                                        {tel.charging ? `${tel.pct}% Charging` : `${tel.pct}%`}
                                                                    </span>
                                                                ) : null}
                                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: tel.syncMode === 'live' ? 'rgba(16,84,174,0.16)' : 'rgba(239,68,68,0.16)', border: `1px solid ${tel.syncMode === 'live' ? 'rgba(16,84,174,0.45)' : 'rgba(248,113,113,0.55)'}`, color: tel.syncMode === 'live' ? '#F2F7FF' : '#FCA5A5' }}>
                                                                    {tel.syncMode === 'live' ? 'Live' : tel.syncMode === 'polling' ? 'Polling' : 'Offline'}
                                                                </span>
                                                            </div>
                                                        );
                                                    })()}
                                                    <span style={{ color: '#F2F7FF', fontSize: 12, fontWeight: 650 }}>Open Tablet Controls ›</span>
                                                </SatinButton>
                                            );
                                        })}
                                    </div>
                                </>
                            )}
                        </>
                    )}
                </div>
            </div>

            {sharedOverlays}
            {!lockedTable && <FloorQuickJumpBar tables={tables} />}
    </CommanderLayout>
    );
}
