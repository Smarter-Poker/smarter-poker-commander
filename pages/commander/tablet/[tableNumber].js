/**
 * Tablet Display - Fullscreen Read-Only Kiosk View for a Single Table
 * /commander/tablet/[tableNumber]?venue=VENUE_ID
 *
 * Each physical tablet opens this URL locked to one table.
 * Anonymous views receive a limited roster; paired credentials reveal the
 * assigned table. Player management enters the verified staff-PIN dealer path.
 *
 * Features:
 * - Fullscreen poker table with seat badges, live drift-free timers, Paused / Meal Break / Missed Blinds badges
 * - Live High Hand pill & Waitlist count badge in felt center
 * - Player Food / Drink / Chip Runner service request drawer (POST /api/commander/services/request)
 * - PIN-protected switch to Dealer Mode (/commander/dealer/[tableNumber])
 * - Real-time via Supabase Realtime (sessions, rotations, games, entries, tournaments, announcements, promotions, high_hands) + 10s fallback polling
 * - Promotion & room announcement marquee ticker (heartbeat handled automatically by tablet-data.js)
 */
import { classifyDown, formatDownClock } from '../../../src/lib/commander/dealerDownAlerts';
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
const DealerStrings = dynamic(() => import('../../../src/components/commander/dealers/DealerStrings'), { ssr: false });
const MysteryChestOverlay = dynamic(() => import('../../../src/components/commander/MysteryChestOverlay'), { ssr: false });
import { useRouter } from 'next/router';
import Head from 'next/head';
import { Lock, Trophy, Users, Printer, QrCode, Wifi, WifiOff, Maximize2 } from 'lucide-react';
import { getVenueId, getStaffSession, getToken } from '../../../src/lib/commander/clientAuth';
const EarnedTierBadge = dynamic(
    () => import('../../../src/components/commander/shared/EarnedTierBadge'),
    { ssr: false }
);
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import useClientNow from '../../../src/hooks/useClientNow';
import { tabletBackground, tabletRoomStyle } from '../../../src/lib/commander/tabletBackground';
import { tabletTheme } from '../../../src/lib/commander/tabletTheme';
let tabletFeedbackMod = null;
function handleTabletControlFeedback(event) {
    if (tabletFeedbackMod) {
        tabletFeedbackMod.tabletControlFeedback?.(event);
        return;
    }
    import('../../../src/lib/commander/tabletFeedback')
        .then((mod) => {
            tabletFeedbackMod = mod;
            mod.tabletControlFeedback?.(event);
        })
        .catch(() => {});
}
import { seatOccupantKey, timersForSeated } from '../../../src/lib/commander/seatAwayTimer';
import { cashClockUrgent } from '../../../src/lib/commander/cashClockUrgent';
const SeatPortrait = dynamic(
    () => import('../../../src/components/commander/tablets/SeatPortrait'),
    { ssr: false }
);
import TabletFeltIdentity from '../../../src/components/commander/tablets/TabletFeltIdentity';
// Only a paired table with a feeder line needs it, so it stays out of the first load.
const TabletFeederPanel = dynamic(() => import('../../../src/components/commander/tablets/TabletFeederPanel'), { ssr: false });
const TabletLivePitAlertsBanner = dynamic(() => import('../../../src/components/commander/tablets/TabletLivePitAlertsBanner'), { ssr: false });
import useTabletPlayerPress from '../../../src/hooks/useTabletPlayerPress';
import { computeSeatPositions } from '../../../src/components/commander/tablets/landscapeSeats';
import ClubArenaTableFelt, { clubArenaRoomStyle, clubArenaDealerPuckStyle, seatScale, seatClass, SEAT_BOX_CLASS, SEAT_BOX_STYLE } from '../../../src/components/commander/shared/ClubArenaTable';
import { apiData, asArray, apiError } from '../../../src/lib/commander/apiShape';
import useAppHeaderOffset from '../../../src/hooks/useAppHeaderOffset';
import useEscapeToClose from '../../../src/hooks/useEscapeToClose';
import { clearDeviceCredential, getDeviceCredential, pairDevice, storeDeviceCredential } from '../../../src/lib/commander/tabletCredentialClient';
import { SatinButton, SatinDialog } from '../../../src/components/commander/shared/Satin';
import { STAFF_PIN_ENTRY_MAX } from '../../../src/lib/commander/staffPinRules';

function isJaqkDemoTabletSession() {
    if (typeof window === 'undefined') return false;
    try {
        const raw = getStaffSession();
        if (!raw) return false;
        const staff = JSON.parse(raw);
        if (!staff || Number(staff.venue_id) !== 1996) return false;
        const email = String(staff.email || '').toLowerCase();
        if (email === 'daniel@bekavactrading.com') return false;
        return Boolean(staff.is_demo === true || email === 'demo@clubjaqk.com' || window.localStorage?.getItem('commander_demo_mode') === 'jaqk');
    } catch {
        return false;
    }
}
import {
    useTabletBatteryTelemetry,
    useTabletPingAlert,
    useTabletRevocationGuard,
    useScreenWakeLock,
    useTabletOnlineStatus,
    appendBatteryQueryParams,
    buildBatteryHeaders,
    createGuardedTabletFetch,
} from '../../../src/lib/commander/tabletDeviceHooks';

let tabletSyncModPromise = null;
function loadTabletSyncBridge() {
    if (!tabletSyncModPromise) {
        tabletSyncModPromise = import('../../../src/components/commander/tablets/TabletSyncBridge')
            .catch((error) => {
                tabletSyncModPromise = null;
                throw error;
            });
    }
    return tabletSyncModPromise;
}

function broadcastChange(entity) {
    return loadTabletSyncBridge()
        .then((module) => module.broadcastChange(entity))
        .catch((error) => {
            console.warn('[tablet] Table Change Could Not Be Broadcast', error);
            return false;
        });
}

const TABLET_SYNC_OPTIONS = {
    entities: ['tables', 'games', 'dealers', 'floor_calls', 'tournaments', 'sessions'],
};
const TabletSyncBridge = dynamic(() => loadTabletSyncBridge(), { ssr: false });
// These preference buttons only read browser-local audio/haptic settings.
const TabletFeedbackControls = dynamic(
    () => import('../../../src/components/commander/tablets/TabletFeedbackControls'),
    { ssr: false }
);
const TabletTournamentPanels = dynamic(
    () => import('../../../src/components/commander/tablets/TabletTournamentPanels'),
    { ssr: false }
);
const IcmChopButton = dynamic(
    () => import('../../../src/components/commander/tournaments/IcmChopModal').then((m) => m.IcmChopButton),
    { ssr: false }
);

const TabletActionIcon = dynamic(
    () => import('../../../src/components/commander/tablets/TabletActionIcon').then(m => m.TabletActionIcon),
    { ssr: false }
);

// The paired tools require an authorized roster. Keep them off the public first load.
const TabletDealerActions = dynamic(
    () => import('../../../src/components/commander/tablets/DealerTools').then(m => m.TabletDealerActions),
    { ssr: false }
);
const CashAlerts = dynamic(
    () => import('../../../src/components/commander/tablets/DealerTools').then(m => m.CashAlerts),
    { ssr: false }
);
const GlobalFloorCallOverlay = dynamic(
    () => import('../../../src/components/commander/shared/GlobalFloorCallOverlay'),
    { ssr: false }
);
const TableConciergeQueuePanel = dynamic(
    () => import('../../../src/components/commander/floor/TableConciergeQueuePanel'),
    { ssr: false }
);
const TabletFloorToolsBar = dynamic(
    () => import('../../../src/components/commander/tablet/TabletFloorToolsBar'),
    { ssr: false }
);
const TabletActionModals = dynamic(
    () => import('../../../src/components/commander/tablets/TabletActionModals'),
    { ssr: false }
);
const importWave3Overlays = () => import('../../../src/components/commander/tablets/TabletWave3Overlays');
const TabletWave3Overlays = dynamic(
    () => import('../../../src/components/commander/tablets/TabletWave3Overlays'),
    { ssr: false }
);
const TabletSeatScanModal = dynamic(
    () => import('../../../src/components/commander/tablets/TabletSeatScanModal'),
    { ssr: false }
);
const PendingSyncBanner = dynamic(
    () => import('../../../src/components/commander/shared/PendingSyncBanner'),
    { ssr: false }
);
const TabletBatchVerifyModal = dynamic(
    () => importWave3Overlays().then((m) => m.TabletBatchVerifyModal),
    { ssr: false }
);
const TabletAuditDrawer = dynamic(
    () => importWave3Overlays().then((m) => m.TabletAuditDrawer),
    { ssr: false }
);
const TabletStatusStrip = dynamic(
    () => importWave3Overlays().then((m) => m.TabletStatusStrip),
    { ssr: false }
);
const TabletExpiredTimersAlert = dynamic(
    () => importWave3Overlays().then((m) => m.TabletExpiredTimersAlert),
    { ssr: false }
);
const LoadError = dynamic(
    () => import('../../../src/components/commander/shared/LoadError'),
    { ssr: false }
);
const SeatedPlayerFreerollMeter = dynamic(
    () => import('../../../src/components/commander/freerolls/SeatedPlayerFreerollMeter'),
    { ssr: false }
);
const TablePresenceQrBadge = dynamic(
    () => import('../../../src/components/commander/tablets/TablePresenceQrBadge'),
    { ssr: false }
);
import { computeTabletPowerProfile } from '../../../src/lib/commander/tabletPowerGovernor';

let tabletOfflineModPromise = null;
function loadTabletOfflineQueue() {
    if (!tabletOfflineModPromise) {
        tabletOfflineModPromise = importWave3Overlays()
            .then((m) => m.tabletOfflineQueue)
            .catch((e) => {
                tabletOfflineModPromise = null;
                throw e;
            });
    }
    return tabletOfflineModPromise;
}

let tabletTelemetryModPromise = null;
function loadTabletTelemetry() {
    if (!tabletTelemetryModPromise) {
        tabletTelemetryModPromise = importWave3Overlays()
            .then((m) => m.tabletTelemetry)
            .catch((e) => {
                tabletTelemetryModPromise = null;
                throw e;
            });
    }
    return tabletTelemetryModPromise;
}

const TABLET_LABEL_ES = {
    sitPlayer: 'Sentar Jugador',
    verifyPlayer: 'Verificar Jugador',
    verify: 'Verificar',
    service: 'Servicio',
    open: 'Libre',
    pendingVerify: 'Verificación Pendiente',
    verifyRoster: 'Verificar Lista',
    syncing: 'Sincronizando...',
    incomingMove: 'Movimiento Entrante',
    blindedOff: 'En Ciegas',
    audit: 'Auditoría',
    arrived: 'Llegó',
    release: 'Liberar',
    holdExpired: 'Reserva Expirada',
};
const TABLET_LABEL_EN = {
    sitPlayer: 'Sit Player',
    verifyPlayer: 'Verify Player',
    verify: 'Verify',
    service: 'Service',
    open: 'Open',
    pendingVerify: 'Pending Verify',
    verifyRoster: 'Verify Roster',
    syncing: 'Syncing...',
    incomingMove: 'Incoming Move',
    blindedOff: 'Blinded Off',
    audit: 'Audit',
    arrived: 'Arrived',
    release: 'Release',
    holdExpired: 'Hold Expired',
};

// Warm offline-capable write helpers once idle so first load stays under budget
// while keeping offline service/pickup writes ready before any Wi-Fi drop.
let tabletWriteHelpersPromise = null;
function loadTabletWriteHelpers() {
    if (!tabletWriteHelpersPromise) {
        tabletWriteHelpersPromise = Promise.all([
            import(/* webpackChunkName: "write" */ '../../../src/lib/commander/resilientWrite'),
            import('../../../src/lib/commander/floorOperationKey'),
        ])
            .then(([rw, fk]) => ({
                resilientWrite: rw.resilientWrite,
                floorOperationKey: fk.floorOperationKey,
                finishFloorOperation: fk.finishFloorOperation,
            }))
            .catch((err) => {
                tabletWriteHelpersPromise = null;
                throw err;
            });
    }
    return tabletWriteHelpersPromise;
}

const sp = seatScale(1100);

let tabletSupabasePromise = null;
function loadTabletSupabase() {
    if (typeof window === 'undefined') return Promise.resolve(null);
    if (!tabletSupabasePromise) {
        tabletSupabasePromise = import('../../../src/lib/supabase')
            .then((mod) => mod?.supabase || mod?.default || null)
            .catch(() => {
                tabletSupabasePromise = null;
                return null;
            });
    }
    return tabletSupabasePromise;
}

const POLL_INTERVAL = 10000;

const SEAT_TIMER_PRESETS = [
    { kind: 'tmw', label: 'Away / TMW (15m)', shortLabel: 'TMW', durationSec: 900 },
    { kind: 'meal_45', label: 'Meal Lock (45m)', shortLabel: 'Meal 45m', durationSec: 2700 },
    { kind: 'meal_60', label: 'Meal Lock (60m)', shortLabel: 'Meal 60m', durationSec: 3600 },
];

const TABLE_HOUSE_RULE_CHIPS = [
    { key: 'straddle', label: 'Straddle' },
    { key: 'bomb_pots', label: 'Bomb Pots' },
    { key: 'run_it_twice', label: 'Run It Twice' },
    { key: 'kill_pot', label: 'Kill Pot' },
    { key: 'no_chop', label: 'No Chop' },
];

function formatTime(seconds) {
    if (!seconds || seconds <= 0) return '0:00';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
}

function getTimerColor(seconds, status) {
    if (status === 'paused' || status === 'meal_break') return '#1054AE';
    if (seconds <= 0) return '#EF4444';
    if (seconds <= 300) return '#EF4444';
    if (seconds <= 900) return '#FCA5A5';
    return '#1054AE';
}

function isSeatPendingVerification(player) {
    return Boolean(player?.is_tournament_player && (player.pending_verification || player.verified === false));
}

function isDealerBadgeCode(code) {
    return /^(?:STAFF-|DLR-|EMP-|GUEST-DEALER\.)/i.test(String(code || '').trim());
}

function extractErr(json, fallback) {
    const e = json?.error;
    if (!e) return json?.message || fallback;
    if (typeof e === 'string') return e;
    return e.message || fallback;
}

function buildTabletAuthHeaders(extra = {}) {
    const headers = { ...extra };
    const staffSess = getStaffSession();
    if (staffSess) headers['x-staff-session'] = staffSess;
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
}

export function ensureBagPhotoProofInit(url, init = {}) {
    if (!url || !String(url).includes('/bag-and-tag')) return init;
    if (!init || !init.body) return init;
    try {
        const parsed = typeof init.body === 'string'
            ? JSON.parse(init.body)
            : (typeof init.body === 'object' && !Array.isArray(init.body) ? init.body : null);
        if (!parsed || typeof parsed !== 'object') return init;
        const isPhotoPayload = Boolean(
            parsed.photo_url || parsed.bag_photo_url || parsed.photo_proof || parsed.photo_data_url || parsed.bag_photo || parsed.bag_photo_data_url
        );
        if (isPhotoPayload && !parsed.action) {
            const patched = { ...parsed, action: 'bag_photo_proof' };
            return {
                ...init,
                body: typeof init.body === 'string' ? JSON.stringify(patched) : patched,
            };
        }
    } catch { /* non-JSON body */ }
    return init;
}

// This is a navigation hint, never staff authority. Public roster row IDs are
// synthetic; only a staff/device view can supply real occupant identities.
export function tabletPlayerActionTarget(seat, access) {
    if (!seat?.player || !Number.isInteger(Number(seat.number)) || Number(seat.number) < 1) return null;
    const target = { player_seat: String(Number(seat.number)) };
    if (access === 'staff' || access === 'device') {
        for (const [field, queryKey] of [
            ['session_id', 'player_session'],
            ['occupancy_id', 'player_occupancy'],
            ['entry_id', 'player_entry'],
            ['member_id', 'player_member'],
        ]) {
            if (seat.player[field] != null && String(seat.player[field]).trim()) target[queryKey] = String(seat.player[field]);
        }
    }
    return target;
}

export default function TabletDisplay() {
    // Start below the app header so its artwork never covers the tablet's controls.
    const headerOffset = useAppHeaderOffset();
    const screenStyle = { ...fullScreenStyle, top: headerOffset };
    // Clear any short-TTL staff session created by a kiosk PIN handoff as soon
    // as the browser returns to the player-facing tablet view.
    useEffect(() => {
        if (typeof window === 'undefined') return;
        if (typeof window !== 'undefined') {
            try {
                if (window.sessionStorage.getItem('commander_kiosk_pin_handoff') === '1') {
                    const rawStaff = window.localStorage.getItem('commander_staff');
                    const parsedStaff = rawStaff ? JSON.parse(rawStaff) : null;
                    const keepDemoStaff = Boolean(
                        parsedStaff
                        && Number(parsedStaff.venue_id) === 1996
                        && parsedStaff.is_demo === true
                        && String(parsedStaff.email || '').toLowerCase() !== 'daniel@bekavactrading.com'
                    );
                    if (!keepDemoStaff) {
                        window.localStorage.removeItem('commander_staff');
                    }
                    window.sessionStorage.removeItem('commander_kiosk_pin_handoff');
                }
            } catch { /* ignore unavailable storage */ }
        }
    }, []);
    useEffect(() => {
        import('../../../src/engine/EventBus')
            .then((m) => m.busEmit?.sessionStart?.('commander-tablet-tableNumber'))
            .catch(() => {});
        const warm = () => {
            loadTabletWriteHelpers().catch(() => {});
            import('../../../src/lib/commander/registerQrFallback')
                .then((m) => m.prewarmQrDecoderOnIdle?.())
                .catch(() => {});
        };
        if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(warm, { timeout: 2500 });
        } else if (typeof window !== 'undefined') {
            setTimeout(warm, 800);
        }
    }, []);
    const router = useRouter();
    const { tableNumber } = router.query;
    const preview = router.query.preview === '1';
    const venue = router.query.venue || router.query.venue_id;

    const [data, setData] = useState(null);
    const [promotions, setPromotions] = useState([]);
    const [announcements, setAnnouncements] = useState([]);
    const [highHand, setHighHand] = useState(null);
    const [waitlistCount, setWaitlistCount] = useState(0);
    const [venueName, setVenueName] = useState('');
    const [loading, setLoading] = useState(true);
    const [offlineScanCount, setOfflineScanCount] = useState(0);
    // The floor tools bar sits in flow at the top of the screen; the floating
    // house-rule chips, corner controls and alerts start below it (they were
    // drawn at top 12 underneath it and could not be tapped).
    const toolsBarRef = useRef(null);
    const [toolsBarH, setToolsBarH] = useState(0);
    useEffect(() => {
        const el = toolsBarRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        const ro = new ResizeObserver(() => setToolsBarH(Math.round(el.getBoundingClientRect().height)));
        ro.observe(el);
        setToolsBarH(Math.round(el.getBoundingClientRect().height));
        return () => ro.disconnect();
    }, [loading]);
    const [error, setError] = useState(null);
    const [loadError, setLoadError] = useState(null);
    const [now, setNow] = useClientNow({ asNumber: true });
    const [lastInteractionMs, setLastInteractionMs] = useState(0);
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        setLastInteractionMs(Date.now());
        const markInteraction = () => setLastInteractionMs(Date.now());
        window.addEventListener('pointerdown', markInteraction, { capture: true, passive: true });
        window.addEventListener('touchstart', markInteraction, { capture: true, passive: true });
        window.addEventListener('keydown', markInteraction, { capture: true });
        return () => {
            window.removeEventListener('pointerdown', markInteraction, { capture: true });
            window.removeEventListener('touchstart', markInteraction, { capture: true });
            window.removeEventListener('keydown', markInteraction, { capture: true });
        };
    }, []);
    const powerProfile = computeTabletPowerProfile({
        seatedCount: asArray(data?.players).length,
        tableStatus: data?.table?.status || '',
        lastInteractionMs,
        nowMs: now || 0,
    });
    const lastFetchAt = useRef(0);
    const dataSequence = useRef(0);
    const credentialEpoch = useRef(0);

    // Tournament clock
    const [clockData, setClockData] = useState(null);
    const clockAnchorRef = useRef({ remaining: null, at: 0, running: false });
    const [h4hState, setH4hState] = useState(null);
    const [h4hBusy, setH4hBusy] = useState(false);
    const fetchHandForHandRef = useRef(null);

    // Player Service Request Drawer
    const [serviceOpen, setServiceOpen] = useState(false);
    const [serviceType, setServiceType] = useState('food');
    const [serviceSeat, setServiceSeat] = useState('');
    const [serviceNotes, setServiceNotes] = useState('');
    const serviceSubmitting = useRef(false);
    const [serviceBusy, setServiceBusy] = useState(false);
    const [toastMsg, setToastMsg] = useState(null);

    // Incoming QR Table Concierge Drawer
    const [conciergeOpen, setConciergeOpen] = useState(false);
    const [conciergeCount, setConciergeCount] = useState(0);

    // Camera QR / Wedge / NFC / Rapid-Seat "Sit Player" & Dealer Push-In Modal
    const [seatScanOpen, setSeatScanOpen] = useState(false);
    const [seatScanTarget, setSeatScanTarget] = useState(null);
    const [seatScanInitialCode, setSeatScanInitialCode] = useState('');
    const [seatScanIntent, setSeatScanIntent] = useState('auto');

    // Wave 4: Batch Verify Roster, Audit Drawer, Hold Actions, Dealer Handoff, Language, Sync, Telemetry & Remote Revoke
    const [batchVerifyOpen, setBatchVerifyOpen] = useState(false);
    const [auditDrawerOpen, setAuditDrawerOpen] = useState(false);
    const [auditStaffSession, setAuditStaffSession] = useState(null);
    const [holdActionBusyKey, setHoldActionBusyKey] = useState('');
    const [dealerHandoffBanner, setDealerHandoffBanner] = useState(null);
    const [syncStatus, setSyncStatus] = useState('polling');
    const [lastSyncedAtMs, setLastSyncedAtMs] = useState(0);
    const [queuedActionsCount, setQueuedActionsCount] = useState(0);
    const [pendingSyncEntryIds, setPendingSyncEntryIds] = useState(() => new Set());
    const [tabletLang, setTabletLang] = useState('en');
    const langInitRef = useRef(false);
    const [powerModeCommand, setPowerModeCommand] = useState(null);
    const [remoteRevoked, setRemoteRevoked] = useState(null);
    const [bootVersion, setBootVersion] = useState(null);
    const telemetryRef = useRef(null);
    const telemetryModRef = useRef(null);
    const syncStatusRef = useRef('polling');
    syncStatusRef.current = syncStatus;

    // PIN-Protected Dealer Mode Switch / Pair / Audit
    const [pinOpen, setPinOpen] = useState(false);
    // 'dealer' switches to Dealer Mode after the PIN; 'pair' pairs tablet; 'audit' opens Audit Drawer.
    const [pinPurpose, setPinPurpose] = useState('dealer');
    const [pinValue, setPinValue] = useState('');
    const [pinError, setPinError] = useState('');
    const [pinBusy, setPinBusy] = useState(false);
    const [playerActionTarget, setPlayerActionTarget] = useState(null);

    // Away / TMW (15m), Meal Lock (45m / 60m) Seat Timers & Table House Rules
    const [storedSeatTimers, setSeatTimers] = useState({});
    const [activeSeatModal, setActiveSeatModal] = useState(null);
    const [activeDirectives, setActiveDirectives] = useState([]);
    const [ackedDirectiveIds, setAckedDirectiveIds] = useState({});
    const [ackingDirectiveId, setAckingDirectiveId] = useState(null);
    const [houseRules, setHouseRules] = useState({});
    const [houseRuleSaving, setHouseRuleSaving] = useState('');
    const pickupSubmitting = useRef(false);
    const [pickupCallSeat, setPickupCallSeat] = useState(null);
    const [printingSlip, setPrintingSlip] = useState(false);
    const [verifyingEntryId, setVerifyingEntryId] = useState('');
    const verifyingEntriesRef = useRef(new Set());
    const [isFullscreen, setIsFullscreen] = useState(true);

    useEffect(() => {
        if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;
        const syncFs = () => {
            const active = Boolean(
                document.fullscreenElement
                || document.webkitFullscreenElement
                || window.navigator?.standalone === true
                || window.matchMedia?.('(display-mode: standalone)')?.matches
                || window.matchMedia?.('(display-mode: fullscreen)')?.matches
            );
            setIsFullscreen(active);
        };
        syncFs();
        document.addEventListener('fullscreenchange', syncFs);
        document.addEventListener('webkitfullscreenchange', syncFs);
        return () => {
            document.removeEventListener('fullscreenchange', syncFs);
            document.removeEventListener('webkitfullscreenchange', syncFs);
        };
    }, []);

    const [fallbackVenueId] = useState(() => getVenueId());
    const lastKnownVenueIdRef = useRef('');
    const rawVenueId = venue || data?.table?.venue_id || fallbackVenueId || '';
    if (rawVenueId) lastKnownVenueIdRef.current = String(rawVenueId);
    const venueId = rawVenueId || lastKnownVenueIdRef.current || '';
    const venueIdRef = useRef(venueId);
    const playerPress = useTabletPlayerPress(`${venueId}:${tableNumber}:${data?.access || 'public'}`);

    useEffect(() => { setPlayerActionTarget(null); }, [venueId, tableNumber]);
    useEffect(() => {
        if (!pinOpen) setPlayerActionTarget(null);
    }, [pinOpen]);

    const openPlayerActions = (seat) => {
        if (preview || !seat?.player) return;
        setPlayerActionTarget(tabletPlayerActionTarget(seat, data?.access));
        setActiveSeatModal(null);
        setPinValue('');
        setPinError('');
        setPinPurpose('dealer');
        setPinOpen(true);
    };

    const readPendingOfflineScanCount = useCallback((vId) => {
        if (!vId || typeof window === 'undefined') return 0;
        try {
            const raw = window.localStorage.getItem(`commander_pending_actions_v1:${vId}`);
            const list = raw ? JSON.parse(raw) : [];
            return Array.isArray(list)
                ? list.filter((i) => {
                    const ep = String(i?.url || i?.endpoint || '');
                    return ep.includes('/player-scan-in') || ep.includes('/tables/dealer-scan') || ep.includes('/dealer/scan-in');
                }).length
                : 0;
        } catch { return 0; }
    }, []);

    useEffect(() => {
        if (!venueId || typeof window === 'undefined') { setOfflineScanCount(0); return undefined; }
        const syncQueued = () => setOfflineScanCount(readPendingOfflineScanCount(venueId));
        syncQueued();
        window.addEventListener('storage', syncQueued);
        window.addEventListener('online', syncQueued);
        window.addEventListener('commander-pending-actions-change', syncQueued);
        return () => {
            window.removeEventListener('storage', syncQueued);
            window.removeEventListener('online', syncQueued);
            window.removeEventListener('commander-pending-actions-change', syncQueued);
        };
    }, [venueId, readPendingOfflineScanCount]);
    useEffect(() => { venueIdRef.current = venueId; }, [venueId]);

    const buildGuardedFetch = useCallback((extraHeaders = {}) => {
        const credVenue = venue || fallbackVenueId || venueIdRef.current || '';
        return createGuardedTabletFetch({
            venueId: credVenue,
            tableNumber,
            onRevoked: (status, json, sentToken) => {
                const handled = Boolean(inspectRevocationRef.current(status, json, sentToken));
                if (handled) wipeLocalTabletStateRef.current?.({ setRemoteBanner: false });
            },
            fetchImpl: (url, init = {}) => {
                const safeInit = ensureBagPhotoProofInit(url, init);
                return fetch(url, {
                    ...safeInit,
                    headers: buildTabletAuthHeaders({ ...extraHeaders, ...(safeInit.headers || {}) }),
                });
            },
        });
    }, [venue, fallbackVenueId, tableNumber]);

    // Wave 3: Shared tablet battery & camera permission telemetry, ping alert, revocation guard, wake lock & online strip
    const { batteryPct, isCharging, cameraPermission = 'unknown' } = useTabletBatteryTelemetry();
    const batteryRef = useRef({ batteryPct: null, isCharging: null, cameraPermission: 'unknown' });
    batteryRef.current = { batteryPct, isCharging, cameraPermission };

    // Phase 6 (P6-03): 60s hardware fleet telemetry heartbeat for Table Tablet
    useEffect(() => {
        if (preview || !venueId || !tableNumber) return undefined;
        let stop = () => {};
        let cancelled = false;
        import('../../../src/lib/commander/hardwareFleetReporter')
            .then(({ startHardwareFleetReporter }) => {
                if (cancelled) return;
                stop = startHardwareFleetReporter({
                    venueId,
                    deviceKey: `table-tablet-${tableNumber}`,
                    label: `Table ${tableNumber} Tablet`,
                    deviceType: 'table_tablet',
                    printerStatus: 'ready',
                });
            })
            .catch(() => {});
        return () => {
            cancelled = true;
            stop();
        };
    }, [preview, venueId, tableNumber]);

    const {
        revokedState,
        inspectResponse: inspectRevocation,
        clearRevokedState,
    } = useTabletRevocationGuard({ tableNumber, venueId });
    const inspectRevocationRef = useRef(inspectRevocation);
    inspectRevocationRef.current = inspectRevocation;

    const { pingActive, dismissPing } = useTabletPingAlert(preview ? null : data?.ping_requested_at);
    const { isActive: wakeLockActive } = useScreenWakeLock(!preview);
    const fetchDataRef = useRef(null);
    const refreshOfflineQueueState = useCallback(() => {
        loadTabletOfflineQueue().then((q) => {
            const pending = q.getPendingTabletActions(venueIdRef.current, tableNumber);
            setQueuedActionsCount(pending.length);
            setPendingSyncEntryIds(q.getPendingVerifyEntryIds(venueIdRef.current, tableNumber));
        }).catch(() => {});
    }, [tableNumber]);

    const flushScopedOfflineQueue = useCallback(async () => {
        if (preview || !tableNumber) return;
        const vid = venueIdRef.current;
        if (!vid) return;
        const q = await loadTabletOfflineQueue();
        const res = await q.flushTabletOfflineQueue(vid, tableNumber, buildGuardedFetch());
        refreshOfflineQueueState();
        if (res.succeeded > 0) {
            fetchDataRef.current?.();
            broadcastChange('tournaments');
            broadcastChange('tables');
        }
    }, [preview, tableNumber, buildGuardedFetch, refreshOfflineQueueState]);

    // Synchronous lockout ref so a revoked tablet NEVER re-hydrates live room
    // data or auto-dismisses the zero-PII lockout on subsequent public 200 polls.
    const isRevokedRef = useRef(false);

    // Complete Zero-PII local wipe when this tablet is revoked/unpaired remotely or via 401
    const wipeLocalTabletState = useCallback(({ reason = '', reassignedToTable = null, setRemoteBanner = true } = {}) => {
        isRevokedRef.current = true;
        // Invalidate every in-flight read, including authenticated replies
        // issued before unpairing. Only new credentials may restore the view.
        dataSequence.current++;
        credentialEpoch.current++;
        setLoading(false);
        setLastSyncedAtMs(0);
        setToastMsg(null);
        const activeVid = venueIdRef.current || venue || fallbackVenueId || '';
        clearDeviceCredential(activeVid, tableNumber);
        loadTabletOfflineQueue()
            .then((q) => {
                if (activeVid && tableNumber) q.clearTabletOfflineQueue(activeVid, tableNumber);
                q.clearTabletOfflineQueue();
            })
            .catch(() => {});
        import('../../../src/lib/commander/offlineQueue')
            .then((m) => m.clearOfflineQueue?.())
            .catch(() => {});
        if (typeof window !== 'undefined') {
            try {
                let keepDemoStaff = false;
                try {
                    const rawStaff = window.localStorage.getItem('commander_staff');
                    const parsedStaff = rawStaff ? JSON.parse(rawStaff) : null;
                    keepDemoStaff = Boolean(
                        parsedStaff
                        && Number(parsedStaff.venue_id) === 1996
                        && parsedStaff.is_demo === true
                        && String(parsedStaff.email || '').toLowerCase() !== 'daniel@bekavactrading.com'
                    );
                } catch { keepDemoStaff = false; }
                if (!keepDemoStaff) {
                    window.localStorage.removeItem('commander_staff');
                }
                window.localStorage.removeItem('commander_staff_override');
                window.localStorage.removeItem('commander_device_token');
                window.sessionStorage.removeItem('commander_kiosk_pin_handoff');
                window.sessionStorage.removeItem('commander_staff_override');
                const keysToRemove = [];
                for (let i = 0; i < window.localStorage.length; i += 1) {
                    const k = window.localStorage.key(i);
                    if (
                        k &&
                        (
                            k.startsWith('commander_device_credential') ||
                            k.startsWith('commander_seat_timers_') ||
                            k === 'commander_pending_actions_v1' ||
                            k.startsWith('commander_pending_actions_v1:') ||
                            k === 'commander_offline_write_queue'
                        )
                    ) {
                        keysToRemove.push(k);
                    }
                }
                for (const k of keysToRemove) {
                    window.localStorage.removeItem(k);
                }
                if (typeof window.indexedDB !== 'undefined' && typeof window.indexedDB.deleteDatabase === 'function') {
                    window.indexedDB.deleteDatabase('commander_offline_v1');
                }
            } catch { /* ignore unavailable storage */ }
        }
        setAuditStaffSession(null);
        setAuditDrawerOpen(false);
        setBatchVerifyOpen(false);
        setActiveSeatModal(null);
        setDealerHandoffBanner(null);
        setSeatScanOpen(false);
        setSeatScanTarget(null);
        setSeatScanInitialCode('');
        setSeatScanIntent('auto');
        setServiceOpen(false);
        setConciergeOpen(false);
        setPinOpen(false);
        setPinValue('');
        setSeatTimers({});
        setData(null);
        setClockData(null);
        setH4hState(null);
        setPromotions([]);
        setAnnouncements([]);
        setHighHand(null);
        setWaitlistCount(0);
        setActiveDirectives([]);
        setQueuedActionsCount(0);
        setPendingSyncEntryIds(new Set());
        if (setRemoteBanner) {
            setRemoteRevoked({
                reason: reason || 'Tablet Unpaired - Scan Or Enter Manager PIN',
                reassignedToTable: reassignedToTable || null,
            });
        }
    }, [venue, fallbackVenueId, tableNumber]);
    const wipeLocalTabletStateRef = useRef(wipeLocalTabletState);
    wipeLocalTabletStateRef.current = wipeLocalTabletState;

    // Ephemeral in-memory audit PIN session: clear on 15m TTL, tab hide, or unmount
    useEffect(() => {
        if (!auditStaffSession) return undefined;
        const expiryTimer = setTimeout(() => {
            setAuditStaffSession(null);
            setAuditDrawerOpen(false);
        }, 15 * 60 * 1000);
        const onVisibility = () => {
            if (typeof document !== 'undefined' && document.hidden) {
                setAuditStaffSession(null);
                setAuditDrawerOpen(false);
            }
        };
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onVisibility);
        }
        return () => {
            clearTimeout(expiryTimer);
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', onVisibility);
            }
        };
    }, [auditStaffSession]);
    useEffect(() => () => { setAuditStaffSession(null); }, []);

    // Wave 4 Security: Redeem short-lived 15-minute ?pair= code on mount and strip immediately from URL
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    const pairAttemptedRef = useRef('');
    const rawPairCode = typeof router.query.pair === 'string' ? router.query.pair.trim() : '';
    useEffect(() => {
        if (!router.isReady || preview || !tableNumber || !rawPairCode) return;
        const attemptKey = `${tableNumber}:${rawPairCode}`;
        if (pairAttemptedRef.current === attemptKey) return;
        pairAttemptedRef.current = attemptKey;
        const epoch = credentialEpoch.current;
        const currentAttempt = () => mountedRef.current && credentialEpoch.current === epoch && pairAttemptedRef.current === attemptKey;

        // Immediately strip ?pair= from browser URL bar & history before any network call or screenshot
        if (typeof window !== 'undefined' && window.history?.replaceState) {
            try {
                const cleanUrl = new URL(window.location.href);
                cleanUrl.searchParams.delete('pair');
                window.history.replaceState(window.history.state, '', `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
            } catch { /* ignore history API errors */ }
        }

        let resolvedVenueForUrl = venue || '';
        (async () => {
            try {
                const res = await fetch('/api/commander/dealer/device-token', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        action: 'redeem_pairing_code',
                        pairing_code: rawPairCode,
                        table_number: Number(tableNumber),
                        ...(venue ? { venue_id: venue } : {}),
                    }),
                });
                const json = await res.json().catch(() => ({}));
                if (!currentAttempt()) return;
                const payload = apiData(json);
                const mintedToken = String(payload?.device_token || payload?.token || payload?.credential || '').trim();
                const targetVenue = payload?.venue_id || venue || venueIdRef.current || fallbackVenueId || '';
                const targetTable = payload?.table_number ?? Number(tableNumber);
                if (targetVenue && !resolvedVenueForUrl) {
                    resolvedVenueForUrl = String(targetVenue);
                }
                if (res.ok && json?.success && mintedToken && targetVenue && Number(targetTable) === Number(tableNumber) && (!venue || String(targetVenue) === String(venue))) {
                    const stored = storeDeviceCredential(targetVenue, mintedToken, payload?.expires_at || null, targetTable);
                    if (stored) {
                        isRevokedRef.current = false;
                        lastKnownVenueIdRef.current = String(targetVenue);
                        venueIdRef.current = targetVenue;
                        clearRevokedState();
                        setRemoteRevoked(null);
                        setToastMsg({ type: 'success', text: 'Tablet Paired With This Table' });
                        fetchDataRef.current?.();
                    } else {
                        setToastMsg({ type: 'error', text: 'Pairing Code Expired Or Invalid - Regenerate Sheet' });
                    }
                } else {
                    setToastMsg({
                        type: 'error',
                        text: extractErr(json, 'Pairing Code Expired Or Invalid - Regenerate Sheet'),
                    });
                }
            } catch {
                if (currentAttempt()) {
                    setToastMsg({ type: 'error', text: 'Pairing Code Expired Or Invalid - Regenerate Sheet' });
                }
            } finally {
                if (currentAttempt()) {
                    const nextQuery = { tableNumber: String(tableNumber) };
                    if (resolvedVenueForUrl) nextQuery.venue = String(resolvedVenueForUrl);
                    router.replace(
                        { pathname: '/commander/tablet/[tableNumber]', query: nextQuery },
                        undefined,
                        { shallow: true }
                    ).catch(() => {});
                }
            }
        })();
    }, [router, router.isReady, preview, tableNumber, rawPairCode, venue, fallbackVenueId, clearRevokedState]);

    const { isOnline, justReconnected } = useTabletOnlineStatus({
        onReconnect: () => {
            fetchDataRef.current?.();
            if (!preview) {
                flushScopedOfflineQueue().catch(() => {});
                import('../../../src/lib/commander/offlineQueue')
                    .then((m) => m.flushOfflineQueue?.())
                    .catch(e => console.warn('[tablet] queued requests unavailable', e?.message));
            }
        },
    });

    // Hydrate stored tablet language (or wait for first tablet-data payload for venue default)
    useEffect(() => {
        if (langInitRef.current || typeof window === 'undefined') return;
        try {
            const stored = window.localStorage.getItem('commander_tablet_lang');
            if (stored) {
                langInitRef.current = true;
                setTabletLang(String(stored).toLowerCase().startsWith('es') ? 'es' : 'en');
                return;
            }
            if (!data) return;
            langInitRef.current = true;
            const def = data?.tablet_ops?.default_tablet_language || 'en';
            setTabletLang(String(def).toLowerCase().startsWith('es') ? 'es' : 'en');
        } catch { /* ignore */ }
    }, [data]);

    useEffect(() => {
        if (!tableNumber) return undefined;
        refreshOfflineQueueState();
        if (venueId && !preview && typeof navigator !== 'undefined' && navigator.onLine) {
            flushScopedOfflineQueue().catch(() => {});
        }
        if (typeof window === 'undefined') return undefined;
        const onQueueChange = () => refreshOfflineQueueState();
        window.addEventListener('commander-tablet-offline-queue-change', onQueueChange);
        return () => window.removeEventListener('commander-tablet-offline-queue-change', onQueueChange);
    }, [tableNumber, venueId, preview, refreshOfflineQueueState, flushScopedOfflineQueue]);

    // Collect live device telemetry safely for periodic heartbeats (lazy-loaded post-mount)
    useEffect(() => {
        if (preview) return undefined;
        let cancelled = false;
        const refreshTelemetry = () => {
            loadTabletTelemetry().then((mod) => {
                if (cancelled) return null;
                telemetryModRef.current = mod;
                return mod.collectTabletTelemetry({
                    wakeLockActive,
                    syncMode: isOnline ? syncStatusRef.current : 'offline',
                    appVersion: bootVersion,
                });
            }).then((snap) => {
                if (!cancelled && snap) telemetryRef.current = snap;
            }).catch(() => {});
        };
        refreshTelemetry();
        const id = setInterval(refreshTelemetry, 30000);
        return () => {
            cancelled = true;
            clearInterval(id);
        };
    }, [preview, wakeLockActive, isOnline, syncStatus, bootVersion]);

    // Auto-dismiss Dealer Handoff Banner after 5 seconds
    useEffect(() => {
        if (!dealerHandoffBanner) return undefined;
        const t = setTimeout(() => setDealerHandoffBanner(null), 5000);
        return () => clearTimeout(t);
    }, [dealerHandoffBanner]);

    // Escape closes the topmost tablet dialog (QA wave 2 A18).
    useEscapeToClose([
        [pinOpen, () => setPinOpen(false)],
        [pingActive, dismissPing],
        [auditDrawerOpen, () => { setAuditDrawerOpen(false); setAuditStaffSession(null); }],
        [batchVerifyOpen, () => setBatchVerifyOpen(false)],
        [seatScanOpen, () => { setSeatScanOpen(false); setSeatScanTarget(null); setSeatScanInitialCode(''); setSeatScanIntent('auto'); }],
        [conciergeOpen, () => setConciergeOpen(false)],
        [serviceOpen, () => setServiceOpen(false)],
        [activeSeatModal, () => setActiveSeatModal(null)],
    ]);

    const seatTimerStorageKey = tableNumber
        ? `commander_seat_timers_${venueId || 'default'}_t${tableNumber}`
        : '';
    const houseRulesStorageKey = tableNumber
        ? `commander_table_house_rules_${venueId || 'default'}_t${tableNumber}`
        : '';

    const reloadLocalSeatTimers = useCallback(() => {
        if (typeof window === 'undefined' || !seatTimerStorageKey) return;
        try {
            const raw = window.localStorage.getItem(seatTimerStorageKey);
            const parsed = raw ? JSON.parse(raw) : {};
            setSeatTimers(parsed && typeof parsed === 'object' ? parsed : {});
        } catch {
            setSeatTimers({});
        }
    }, [seatTimerStorageKey]);

    const reloadLocalHouseRules = useCallback(() => {
        if (typeof window === 'undefined' || !houseRulesStorageKey) return;
        try {
            const raw = window.localStorage.getItem(houseRulesStorageKey);
            const parsed = raw ? JSON.parse(raw) : {};
            if (parsed && typeof parsed === 'object') {
                setHouseRules((prev) => ({ ...prev, ...parsed }));
            }
        } catch { /* ignore */ }
    }, [houseRulesStorageKey]);

    useEffect(() => {
        reloadLocalSeatTimers();
        reloadLocalHouseRules();
        if (typeof window === 'undefined') return;
        const onStorage = (ev) => {
            if (ev.key === seatTimerStorageKey) reloadLocalSeatTimers();
            if (ev.key === houseRulesStorageKey) reloadLocalHouseRules();
        };
        window.addEventListener('storage', onStorage);
        return () => {
            window.removeEventListener('storage', onStorage);
        };
    }, [seatTimerStorageKey, houseRulesStorageKey, reloadLocalSeatTimers, reloadLocalHouseRules]);

    useEffect(() => {
        if (data?.table?.house_rules && typeof data.table.house_rules === 'object' && !Array.isArray(data.table.house_rules)) {
            setHouseRules((prev) => ({ ...prev, ...data.table.house_rules }));
        }
    }, [data?.table?.house_rules]);

    useEffect(() => {
        if (!toastMsg) return;
        const t = setTimeout(() => setToastMsg(null), 4000);
        return () => clearTimeout(t);
    }, [toastMsg]);

    // Lightweight table-scoped poll for incoming QR Table Concierge count badge
    const fetchConciergeCount = useCallback(async (signal) => {
        if (!router.isReady || !venueId || !tableNumber) return;
        if (!preview && isRevokedRef.current && !getDeviceCredential(venueId, tableNumber)) return;
        try {
            const opts = signal instanceof AbortSignal ? { signal } : {};
            const res = await fetch(
                `/api/commander/player/table-concierge?venue_id=${encodeURIComponent(venueId)}&table_number=${encodeURIComponent(tableNumber)}`,
                opts
            );
            if (!res.ok) return;
            const json = await res.json().catch(() => ({}));
            if (json?.success) {
                const d = apiData(json);
                setConciergeCount(asArray(d.requests).length);
            }
        } catch (err) {
            if (err?.name !== 'AbortError') console.warn('[tablet/[tableNumber]] concierge count error:', err);
        }
    }, [router.isReady, venueId, tableNumber]);

    useEffect(() => {
        if (!router.isReady || !venueId || !tableNumber) return;
        const ctrl = new AbortController();
        fetchConciergeCount(ctrl.signal);
        const poll = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchConciergeCount(ctrl.signal);
        }, 15000);
        return () => {
            ctrl.abort();
            clearInterval(poll);
        };
    }, [router.isReady, venueId, tableNumber, fetchConciergeCount]);

    /* ─── Data Fetching (plain fetch w/ AbortController - never commanderFetch!) ─── */
    const fetchData = useCallback(async (signal) => {
        if (!router.isReady || !tableNumber) return;
        const demoStaffActive = typeof isJaqkDemoTabletSession === 'function' && isJaqkDemoTabletSession();
        if (demoStaffActive) isRevokedRef.current = false;
        if (
            !demoStaffActive
            && typeof window !== 'undefined'
            && (/[?&]demo=jaqk(?:&|$)/i.test(window.location.search) || Boolean(window.sessionStorage?.getItem('jaqk_dl')))
        ) {
            return;
        }
        const vidParam = venue || (typeof fallbackVenueId !== 'undefined' ? fallbackVenueId : '') || (demoStaffActive ? '1996' : '');
        const credentialVenue = vidParam || (typeof venueIdRef !== 'undefined' ? venueIdRef.current : '') || '';
        if (!preview && isRevokedRef.current && !getDeviceCredential(credentialVenue, tableNumber)) {
            setLoading(false);
            return;
        }
        const sequence = ++dataSequence.current;
        const stale = () => sequence !== dataSequence.current || signal?.aborted;
        try {
            const baseUrl = `/api/commander/dealer/tablet-data?table=${tableNumber}${vidParam ? `&venue_id=${encodeURIComponent(vidParam)}` : ''}${preview ? '&preview=1' : ''}`;
            const fetchOpts = signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {};
            // A paired tablet proves its room and table with its device
            // credential and reports battery telemetry; preview mode skips both.
            let res;
            let sentStoredCredential = false;
            let revocationTriggered = false;
            if (preview || demoStaffActive) {
                res = await fetch(baseUrl, { ...fetchOpts, headers: buildTabletAuthHeaders() });
            } else {
                sentStoredCredential = Boolean(getDeviceCredential(credentialVenue, tableNumber));
                const tMod = telemetryModRef.current;
                const liveTelemetry = telemetryRef.current;
                const mergedTelemetry = liveTelemetry
                    ? {
                        ...liveTelemetry,
                        battery_pct: batteryRef.current.batteryPct ?? liveTelemetry.battery_pct,
                        battery_charging: batteryRef.current.isCharging ?? liveTelemetry.battery_charging,
                        camera_permission: batteryRef.current.cameraPermission !== 'unknown'
                            ? batteryRef.current.cameraPermission
                            : liveTelemetry.camera_permission,
                    }
                    : null;
                const url = (tMod && mergedTelemetry)
                    ? tMod.appendTelemetryQueryParams(baseUrl, mergedTelemetry)
                    : appendBatteryQueryParams(baseUrl, batteryRef.current);
                const telemetryHeaders = {
                    ...buildBatteryHeaders(batteryRef.current),
                    ...(tMod && mergedTelemetry ? tMod.buildTelemetryHeaders(mergedTelemetry) : {}),
                };
                const guardedFetch = createGuardedTabletFetch({
                    venueId: credentialVenue,
                    tableNumber,
                    onRevoked: (status, json, sentToken) => {
                        revocationTriggered = Boolean(inspectRevocationRef.current(status, json, sentToken));
                        if (revocationTriggered) wipeLocalTabletStateRef.current?.({ setRemoteBanner: false });
                    },
                });
                res = await guardedFetch(url, { ...fetchOpts, headers: telemetryHeaders });
            }
            const json = await res.json().catch(() => ({}));
            if (stale()) return;
            if (!res.ok || !json?.success || !Array.isArray(apiData(json).players) || !apiData(json).table) {
                if (revocationTriggered) {
                    setLoading(false);
                    return;
                }
                if (!preview && !sentStoredCredential && (res.status === 401 || res.status === 403)) {
                    const handled = inspectRevocationRef.current(res.status, json, null);
                    if (handled) {
                        wipeLocalTabletStateRef.current?.({ setRemoteBanner: false });
                        setLoading(false);
                        return;
                    }
                }
                setError(extractErr(json, 'Failed To Load Table Data'));
                setLoadError(apiError(res, json, 'Table Display'));
                setLoading(false);
                return;
            }
            const d = apiData(json);
            if (!preview && isRevokedRef.current && d.access === 'public') {
                setLoading(false);
                return;
            }
            if (d.access === 'device' || d.access === 'staff') {
                isRevokedRef.current = false;
                clearRevokedState();
                setRemoteRevoked(null);
            }
            setData(d);
            if (d.venue_name) setVenueName(d.venue_name);
            setPromotions(asArray(d.promotions));
            setAnnouncements(asArray(d.announcements));
            setHighHand(d.high_hand || null);
            setWaitlistCount(Number(d.waitlist_count) || 0);
            setActiveDirectives(asArray(d.active_directives));
            const syncedNow = Date.now();
            lastFetchAt.current = syncedNow;
            setLastSyncedAtMs(syncedNow);
            setError(null);
            setLoadError(null);
        } catch (err) {
            if (!stale() && err?.name !== 'AbortError') {
                console.warn('[tablet/[tableNumber]] fetch error:', err);
                setError('Connection Lost - Retrying...');
                setLoadError('Could Not Load Table Display');
            }
        } finally {
            if (!stale()) setLoading(false);
        }
    }, [router.isReady, tableNumber, venue, fallbackVenueId, preview, clearRevokedState]);

    fetchDataRef.current = fetchData;

    const onTabletSyncRefetch = useCallback(() => {
        fetchData();
        reloadLocalSeatTimers();
        reloadLocalHouseRules();
    }, [fetchData, reloadLocalSeatTimers, reloadLocalHouseRules]);

    useEffect(() => {
        if (!router.isReady || !tableNumber) return;
        const ctrl = new AbortController();
        fetchData(ctrl.signal);
        if (typeof navigator !== 'undefined' && navigator.onLine && !preview) {
            flushScopedOfflineQueue().catch(() => {});
            import('../../../src/lib/commander/offlineQueue')
                .then((m) => m.flushOfflineQueue?.())
                .catch(e => console.warn('[tablet] queued requests unavailable', e?.message));
        }
        const poll = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchData(ctrl.signal);
        }, powerProfile.pollIntervalMs || POLL_INTERVAL);
        return () => {
            ctrl.abort();
            clearInterval(poll);
        };
    }, [router.isReady, tableNumber, fetchData, preview, powerProfile.pollIntervalMs]);

    // Pair this tablet silently when the browser already holds a staff session
    // for this room (opened from Table Tablets, or a signed-in floor device).
    // Never override an explicit `?pair=` redemption flow (valid or failed).
    useEffect(() => {
        if (preview || isJaqkDemoTabletSession() || !router.isReady || !tableNumber || !venueId || rawPairCode || pairAttemptedRef.current) return undefined;
        if (getDeviceCredential(venueId, tableNumber)) return undefined;
        const staffSess = getStaffSession();
        if (!staffSess) return undefined;
        let cancelled = false;
        pairDevice({ venueId, tableNumber: Number(tableNumber), staffSession: staffSess, bearer: getToken() })
            .then((ok) => { if (ok && !cancelled) fetchData(); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [router.isReady, tableNumber, venueId, fetchData, preview, rawPairCode]);

    // 1-second local clock for drift-free countdowns (throttled when idle governor enters eco_idle / deep_sleep)
    useEffect(() => {
        const tickMs = powerProfile.throttleTimers ? 15000 : 1000;
        const tick = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            setNow(Date.now());
        }, tickMs);
        return () => clearInterval(tick);
    }, [setNow, powerProfile.throttleTimers]);

    const acknowledgeDirective = useCallback(async (directive) => {
        if (preview || !directive?.id || ackingDirectiveId === directive.id) return;
        const parsedTable = parseInt(tableNumber, 10);
        if (!Number.isInteger(parsedTable) || parsedTable < 1) return;
        const dirId = directive.id;
        setAckingDirectiveId(dirId);
        setAckedDirectiveIds((prev) => ({ ...prev, [dirId]: true }));
        try {
            const hasCred = Boolean(getDeviceCredential(venueId, tableNumber));
            const fetcher = hasCred
                ? buildGuardedFetch()
                : (u, init) => fetch(u, { ...init, headers: buildTabletAuthHeaders(init?.headers || {}) });
            const res = await fetcher('/api/commander/floor/directives', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'acknowledge',
                    directive_id: dirId,
                    table_number: parsedTable,
                    venue_id: venueId || undefined,
                }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json?.success) {
                setAckedDirectiveIds((prev) => {
                    const next = { ...prev };
                    delete next[dirId];
                    return next;
                });
                setToastMsg({ type: 'error', text: extractErr(json, 'Could Not Acknowledge Directive') });
                return;
            }
            setActiveDirectives((prev) => prev.filter((item) => item.id !== dirId));
            setToastMsg({ type: 'success', text: 'Floor Directive Acknowledged' });
            broadcastChange('tables');
        } catch {
            setAckedDirectiveIds((prev) => {
                const next = { ...prev };
                delete next[dirId];
                return next;
            });
            setToastMsg({ type: 'error', text: 'Connection Error - Try Again' });
        } finally {
            setAckingDirectiveId(null);
        }
    }, [preview, ackingDirectiveId, tableNumber, venueId, buildGuardedFetch]);

    /* ─── Supabase Realtime (includes tournaments, announcements, promotions, high_hands) ─── */
    useEffect(() => {
        if (typeof window === 'undefined' || !router.isReady || !tableNumber || !venueId) return undefined;
        let disposed = false;
        let reconnects = 0;
        const MAX_RECONNECT = 3;
        let currentChannel = null;
        let unsubBroadcast = null;
        let reconnectTimer = null;
        let client = null;

        function connectChannel() {
            if (disposed || !client) return;
            if (currentChannel) {
                try { client.removeChannel(currentChannel); } catch { /* ignore */ }
            }
            const channel = client
                .channel(`tablet-${tableNumber}-${Date.now()}`)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_table_sessions', filter: `table_number=eq.${tableNumber}` }, () => fetchData())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_dealer_rotations', filter: `table_number=eq.${tableNumber}` }, () => fetchData())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_games', filter: `venue_id=eq.${venueId}` }, () => fetchData())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_tournament_entries', filter: `table_number=eq.${tableNumber}` }, () => fetchData())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_tournaments', filter: `venue_id=eq.${venueId}` }, () => { fetchData(); fetchHandForHandRef.current?.(); })
                .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_club_announcements', filter: `venue_id=eq.${venueId}` }, () => fetchData())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_promotions', filter: `venue_id=eq.${venueId}` }, () => fetchData())
                .on('postgres_changes', { event: '*', schema: 'public', table: 'commander_high_hands', filter: `venue_id=eq.${venueId}` }, () => fetchData())
                .subscribe((status) => {
                    if (disposed) return;
                    if (status === 'SUBSCRIBED') {
                        reconnects = 0;
                    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                        if (reconnects < MAX_RECONNECT) {
                            reconnects++;
                            reconnectTimer = setTimeout(connectChannel, 3000 * reconnects);
                        }
                    }
                });
            currentChannel = channel;
        }

        Promise.all([
            loadTabletSupabase(),
            import('../../../src/lib/commander/tabletBroadcastClient'),
        ]).then(([sb, {
            subscribeTableSync,
            extractLocalDeviceId,
            matchesDeviceRevokePayload,
            matchesFleetPowerPayload,
        }]) => {
            if (disposed || !sb) return;
            client = sb;
            connectChannel();
            unsubBroadcast = subscribeTableSync(
                sb,
                venueId,
                tableNumber,
                (payload) => {
                    if (disposed) return;
                    const evt = String(payload?.event_type || payload?.reason || '');
                    if (evt === 'device_revoked') {
                        if (preview || isJaqkDemoTabletSession()) return;
                        const localDeviceId = extractLocalDeviceId(getDeviceCredential(venueId, tableNumber));
                        if (!matchesDeviceRevokePayload(payload, { tableNumber, localDeviceId })) return;
                        wipeLocalTabletStateRef.current?.({
                            reason: payload?.reason || 'Tablet Unpaired - Scan Or Enter Manager PIN',
                            reassignedToTable: payload?.reassigned_to_table || null,
                            setRemoteBanner: true,
                        });
                        return;
                    }
                    if (evt === 'fleet_power_mode') {
                        if (preview) return;
                        if (!matchesFleetPowerPayload(payload, tableNumber)) return;
                        const nextMode = String(payload?.mode || '').toLowerCase();
                        if (nextMode === 'dim' || nextMode === 'wake') {
                            setPowerModeCommand({ mode: nextMode, ts: Date.now() });
                        }
                        return;
                    }
                    fetchData();
                },
                {
                    onStatusChange: (nextStatus) => {
                        if (!disposed) setSyncStatus(nextStatus);
                    },
                }
            );
        }).catch(() => {});

        return () => {
            disposed = true;
            if (reconnectTimer) clearTimeout(reconnectTimer);
            if (typeof unsubBroadcast === 'function') {
                try { unsubBroadcast(); } catch { /* ignore */ }
            }
            if (currentChannel && client) {
                try { client.removeChannel(currentChannel); } catch { /* ignore */ }
            }
        };
    }, [router.isReady, tableNumber, venueId, fetchData, preview]);

    /* ─── Tournament Clock (with AbortController cleanup) ──────── */
    const tournamentId = data?.table?.tournament_id || null;
    const isTournamentTable = Boolean(tournamentId);

    const fetchClock = useCallback(async (signal) => {
        if (!tournamentId) return;
        try {
            const fetchOpts = signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {};
            const res = await buildGuardedFetch()(`/api/commander/tournaments/${tournamentId}/clock`, fetchOpts);
            if (!res.ok) return;
            const json = await res.json().catch(() => ({}));
            if (!json.success) return;
            const d = apiData(json);
            setClockData(d);
            const remaining = d.clock?.timeRemaining;
            clockAnchorRef.current = {
                remaining: typeof remaining === 'number' ? remaining : null,
                at: Date.now(),
                running: !!d.clock?.isRunning && !d.clock?.isPaused
            };
        } catch (err) {
            if (err?.name !== 'AbortError') console.warn('Tablet clock fetch error:', err);
        }
    }, [tournamentId, buildGuardedFetch]);

    const fetchHandForHand = useCallback(async (signal) => {
        if (!tournamentId) return;
        try {
            const headers = buildTabletAuthHeaders();
            const fetchOpts = {
                headers,
                ...(signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {})
            };
            const res = await buildGuardedFetch()(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, fetchOpts);
            if (!res.ok) return;
            const json = await res.json().catch(() => ({}));
            if (json?.success) setH4hState(apiData(json));
        } catch (err) {
            if (err?.name !== 'AbortError') console.warn('Tablet H4H fetch error:', err);
        }
    }, [tournamentId, buildGuardedFetch]);

    useEffect(() => {
        fetchHandForHandRef.current = fetchHandForHand;
    }, [fetchHandForHand]);

    useEffect(() => {
        if (!tournamentId) {
            setClockData(null);
            setH4hState(null);
            clockAnchorRef.current = { remaining: null, at: 0, running: false };
            return;
        }
        const ctrl = new AbortController();
        fetchClock(ctrl.signal);
        fetchHandForHand(ctrl.signal);
        const poll = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchClock(ctrl.signal);
            fetchHandForHand(ctrl.signal);
        }, 30000);
        return () => {
            ctrl.abort();
            clearInterval(poll);
        };
    }, [tournamentId, fetchClock, fetchHandForHand]);

    // Fast 5s Hand-For-Hand sync poll while active
    const isTabletH4hActive = Boolean(isTournamentTable && h4hState?.active);
    useEffect(() => {
        if (!tournamentId || !isTabletH4hActive) return;
        const poll = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchHandForHand();
        }, 5000);
        return () => clearInterval(poll);
    }, [tournamentId, isTabletH4hActive, fetchHandForHand]);

    const toggleTabletHandForHand = async () => {
        if (preview || !tournamentId || h4hBusy) return;
        const parsedTableNum = parseInt(tableNumber, 10);
        if (!Number.isInteger(parsedTableNum) || parsedTableNum <= 0) return;
        const completedList = asArray(h4hState?.completed_tables).map((t) => Number(t));
        const isCurrentlyComplete = completedList.includes(parsedTableNum);
        const nextAction = isCurrentlyComplete ? 'table_in_progress' : 'table_complete';
        setH4hBusy(true);
        try {
            const headers = buildTabletAuthHeaders({ 'Content-Type': 'application/json' });
            const res = await buildGuardedFetch()(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ action: nextAction, table_number: parsedTableNum })
            });
            const json = await res.json().catch(() => ({}));
            if (res.status === 401 || res.status === 403) {
                setToastMsg({ type: 'error', text: 'Enter Staff PIN To Pair Tablet For Hand-For-Hand' });
                setPinValue('');
                setPinError('');
                setPinPurpose('pair');
                setPinOpen(true);
                return;
            }
            if (!res.ok || !json?.success) {
                setToastMsg({ type: 'error', text: extractErr(json, 'Failed To Update Hand-For-Hand Status') });
                return;
            }
            setH4hState(apiData(json));
            broadcastChange('tournaments');
            setToastMsg({
                type: 'success',
                text: nextAction === 'table_complete'
                    ? `Table ${parsedTableNum} Marked Hand Complete`
                    : `Table ${parsedTableNum} Reverted To Hand In Progress`
            });
        } catch {
            setToastMsg({ type: 'error', text: 'Connection Error - Try Again' });
        } finally {
            setH4hBusy(false);
        }
    };

    /* ─── Actions: Service Request & PIN Dealer Switch ─────────── */
    const submitServiceRequest = async () => {
        if (!venueId || !tableNumber) {
            setToastMsg({ type: 'error', text: 'Venue Not Ready Yet.' });
            return;
        }
        if (serviceSubmitting.current || preview) return;
        serviceSubmitting.current = true;
        setServiceBusy(true);
        try {
            const { resilientWrite, floorOperationKey, finishFloorOperation } = await loadTabletWriteHelpers();
            const floorCall = serviceType === 'floor';
            const label = floorCall ? 'Floor Call' : serviceType === 'chips' ? 'Chip Runner' : serviceType === 'drink' ? 'Drink Service' : 'Food Service';
            const action = `tablet-${tableNumber}-service`;
            const wr = await resilientWrite(
                floorCall ? '/api/commander/floor-call' : '/api/commander/services/request',
                {
                    method: 'POST',
                    headers: { 'X-Idempotency-Key': floorOperationKey(venueId, action, [serviceType, serviceSeat, serviceNotes.trim()]) },
                    body: {
                        venue_id: venueId,
                        table_number: parseInt(tableNumber, 10),
                        seat_number: serviceSeat ? parseInt(serviceSeat, 10) : null,
                        request_type: serviceType,
                        source: 'table_tablet',
                        details: serviceNotes.trim() ? { notes: serviceNotes.trim() } : {},
                    },
                },
                {
                    actionType: floorCall ? 'floor_call' : 'service_request',
                    label: `${label} - Table ${tableNumber}`,
                    fetchImpl: buildGuardedFetch(),
                }
            );
            if (!wr.ok) {
                setToastMsg({ type: 'error', text: wr.error || 'Service Request Failed' });
                return;
            }
            setToastMsg({
                type: 'success',
                text: wr.queuedOffline
                    ? `Offline - ${label} Queued For Auto-Sync`
                    : `${label} Requested For Table ${tableNumber}!`,
            });
            finishFloorOperation(venueId, action);
            if (!wr.queuedOffline) { fetchData(); broadcastChange('floor_calls'); }
            setServiceOpen(false);
            setServiceNotes('');
        } catch {
            setToastMsg({ type: 'error', text: 'Connection Error - Try Again' });
        } finally {
            serviceSubmitting.current = false;
            setServiceBusy(false);
        }
    };

    const verifyPinAndSwitch = async () => {
        if (preview) return;
        const cleanPin = String(pinValue || '').replace(/\D/g, '');
        if (cleanPin.length !== STAFF_PIN_ENTRY_MAX) {
            setPinError('Enter A 4-Digit Staff PIN');
            return;
        }
        const epoch = credentialEpoch.current;
        setPinBusy(true);
        setPinError('');
        try {
            const res = await fetch('/api/commander/staff/verify-pin', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pin_code: cleanPin,
                    venue_id: venueId || undefined,
                    purpose: 'override',
                })
            });
            if (res.status >= 500) {
                setPinError('Server Error Checking PIN. Try Again.');
                return;
            }
            const json = await res.json().catch(() => ({}));
            if (!mountedRef.current || epoch !== credentialEpoch.current) return;
            const payload = apiData(json);
            const verifiedStaff = payload.staff || payload.session || null;
            if (res.ok && json.success && payload.valid !== false && verifiedStaff?.id) {
                // Any staff PIN entered on this tablet pairs it with its table.
                const paired = await pairDevice({ venueId, tableNumber: Number(tableNumber), staffSession: verifiedStaff });
                if (!mountedRef.current || epoch !== credentialEpoch.current) return;
                if (paired) {
                    isRevokedRef.current = false;
                    clearRevokedState();
                    setRemoteRevoked(null);
                }
                setPinOpen(false);
                setPinValue('');
                if (pinPurpose === 'pair') {
                    setToastMsg(paired
                        ? { type: 'success', text: 'Tablet Paired With This Table' }
                        : { type: 'error', text: 'Could Not Pair This Tablet - Try Again' });
                    fetchData();
                    return;
                }
                const verifiedSession = {
                    ...verifiedStaff,
                    auth_type: verifiedStaff.auth_type || 'pin',
                    pin_verified: true,
                    ...(payload.permissions ? { permissions: payload.permissions } : {}),
                };
                if (pinPurpose === 'audit') {
                    // Keep audit Manager PIN strictly in ephemeral React memory (never localStorage/sessionStorage)
                    setAuditStaffSession(verifiedSession);
                    setAuditDrawerOpen(true);
                    return;
                }
                if (typeof window !== 'undefined') {
                    try {
                        window.localStorage.setItem('commander_staff', JSON.stringify(verifiedSession));
                        window.sessionStorage.setItem('commander_kiosk_pin_handoff', '1');
                        if (payload.venue && typeof payload.venue === 'object') {
                            window.localStorage.setItem('commander_venue', JSON.stringify(payload.venue));
                        }
                        if (verifiedStaff.venue_id !== undefined && verifiedStaff.venue_id !== null) {
                            window.localStorage.setItem('commander_active_venue_id', String(verifiedStaff.venue_id));
                        }
                    } catch { /* ignore unavailable storage */ }
                }
                const targetQuery = pinPurpose === 'dealer' && playerActionTarget
                    ? `?${new URLSearchParams(playerActionTarget).toString()}`
                    : '';
                router.push(`/commander/dealer/${tableNumber}${targetQuery}`);
            } else {
                setPinError(extractErr(json, 'Invalid Staff PIN'));
            }
        } catch {
            setPinError('Network Error - Try Again');
        } finally {
            setPinBusy(false);
        }
    };

    const startSeatTimer = (seatNum, preset, player) => {
        if (preview) return;
        const key = String(seatNum);
        const nowMs = Date.now();
        const entry = {
            kind: preset.kind,
            label: preset.label,
            shortLabel: preset.shortLabel,
            durationSec: preset.durationSec,
            startedAt: nowMs,
            expiresAt: nowMs + preset.durationSec * 1000,
            playerName: player?.player_name || `Seat ${seatNum}`,
            occupant: seatOccupantKey(player),
        };
        setSeatTimers((prev) => {
            const next = { ...prev, [key]: entry };
            if (typeof window !== 'undefined' && seatTimerStorageKey) {
                try {
                    window.localStorage.setItem(seatTimerStorageKey, JSON.stringify(next));
                } catch { /* ignore */ }
            }
            return next;
        });
        setNow(nowMs);
        broadcastChange('tables');
        setToastMsg({ type: 'success', text: `Seat ${seatNum} ${preset.label} Started` });
    };

    const clearSeatTimer = (seatNum) => {
        if (preview) return;
        const key = String(seatNum);
        setSeatTimers((prev) => {
            const next = { ...prev };
            delete next[key];
            if (typeof window !== 'undefined' && seatTimerStorageKey) {
                try {
                    window.localStorage.setItem(seatTimerStorageKey, JSON.stringify(next));
                } catch { /* ignore */ }
            }
            return next;
        });
        broadcastChange('tables');
        setToastMsg({ type: 'success', text: `Seat ${seatNum} Timer Cleared` });
    };

    const verifyTournamentPlayer = useCallback(async (player) => {
        if (preview || !player) return;
        const tournId = player.tournament_id || tournamentId;
        const entryId = player.entry_id || player.id;
        if (!tournId || !entryId || verifyingEntriesRef.current.has(entryId)) return;
        verifyingEntriesRef.current.add(entryId);
        setVerifyingEntryId(entryId);
        const verifyUrl = `/api/commander/tournaments/${encodeURIComponent(tournId)}/entries/${encodeURIComponent(entryId)}/verify`;
        const verifyBody = {
            table_number: parseInt(tableNumber, 10),
            seat_number: player.seat_number,
            method: 'dealer_tap',
        };
        let qMod = null;
        let idempotencyKey = '';
        const queueOfflineVerify = () => {
            qMod?.enqueueTabletAction(venueId, tableNumber, {
                actionType: 'verify',
                url: verifyUrl,
                method: 'POST',
                body: verifyBody,
                entryId,
                seatNumber: player.seat_number,
                idempotencyKey,
                label: player.seat_number != null
                    ? `Verify Seat ${player.seat_number} - Table ${tableNumber}`
                    : `Verify Seat - Table ${tableNumber}`,
            });
            refreshOfflineQueueState();
            setActiveSeatModal((cur) => (
                cur && (cur.player?.entry_id || cur.player?.id) === entryId ? null : cur
            ));
            setToastMsg({
                type: 'success',
                text: `Offline - ${player.player_name || 'Player'} Verification Queued`,
            });
        };
        try {
            qMod = await loadTabletOfflineQueue();
            idempotencyKey = qMod.createTabletIdempotencyKey();
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                queueOfflineVerify();
                return;
            }
            const res = await buildGuardedFetch()(verifyUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Idempotency-Key': idempotencyKey,
                },
                body: JSON.stringify(verifyBody),
            });
            if (qMod.isTabletNetworkError(null, res)) {
                queueOfflineVerify();
                return;
            }
            const json = await res.json().catch(() => ({}));
            if (res.status === 403 && [json?.code, json?.error?.code].some((c) => c === 'WRONG_TABLE' || c === 'TABLE_MISMATCH')) {
                // The tablet is paired; the player was moved to another table.
                setToastMsg({ type: 'error', text: extractErr(json, 'This Player Is No Longer At This Table') });
                await fetchData();
                return;
            }
            if (res.status === 401 || res.status === 403) {
                setToastMsg({ type: 'error', text: 'Pair Tablet Or Enter Staff PIN To Verify Player' });
                setPinValue('');
                setPinError('');
                setPinPurpose('pair');
                setPinOpen(true);
                return;
            }
            if (!res.ok || !json?.success) {
                setToastMsg({ type: 'error', text: extractErr(json, 'Failed To Verify Player') });
                return;
            }
            setToastMsg({
                type: 'success',
                text: `${player.player_name || 'Player'} Verified Active`,
            });
            setActiveSeatModal((cur) => (
                cur && (cur.player?.entry_id || cur.player?.id) === entryId ? null : cur
            ));
            broadcastChange('tournaments');
            broadcastChange('tables');
            await fetchData();
        } catch (err) {
            if (qMod?.isTabletNetworkError(err)) {
                queueOfflineVerify();
                return;
            }
            setToastMsg({ type: 'error', text: 'Connection Error - Try Again' });
        } finally {
            verifyingEntriesRef.current.delete(entryId);
            setVerifyingEntryId((cur) => (cur === entryId ? '' : cur));
        }
    }, [preview, tournamentId, tableNumber, venueId, buildGuardedFetch, fetchData, refreshOfflineQueueState]);

    // Wave 4: Zero-click background Dealer Badge push-in (STAFF- / DLR- / EMP-)
    const dealerScanInBusyRef = useRef(false);
    const handleBackgroundDealerBadge = useCallback(async (rawCode) => {
        if (preview || !tableNumber || dealerScanInBusyRef.current) return;
        if (data?.access !== 'device' && data?.access !== 'staff') return;
        const code = String(rawCode || '').trim();
        if (!isDealerBadgeCode(code)) return;
        dealerScanInBusyRef.current = true;
        try {
            const res = await buildGuardedFetch()('/api/commander/tables/dealer-scan', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    qr_code: code,
                    table_number: parseInt(tableNumber, 10),
                    ...(venueIdRef.current ? { venue_id: venueIdRef.current } : {}),
                }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json?.success) {
                setToastMsg({ type: 'error', text: extractErr(json, 'Dealer Badge Scan Failed') });
                return;
            }
            const d = apiData(json);
            const summary = d.handoff_summary || {};
            setDealerHandoffBanner({
                dealerName: d.dealer_name || d.dealer?.name || 'Dealer',
                downNumber: summary.down_number ?? d.down_number ?? 1,
                mealBreaks: Number(summary.meal_breaks || 0),
                pendingVerifyCount: Number(summary.pending_verify_count || 0),
                openFloorCalls: Number(summary.open_floor_calls || 0),
                incomingHolds: Number(summary.incoming_holds || 0),
            });
            broadcastChange('dealers');
            broadcastChange('tables');
            fetchDataRef.current?.();
        } catch {
            setToastMsg({ type: 'error', text: 'Connection Error - Dealer Badge Scan Failed' });
        } finally {
            dealerScanInBusyRef.current = false;
        }
    }, [preview, tableNumber, buildGuardedFetch]);

    const anyModalOpen = Boolean(
        seatScanOpen || serviceOpen || pinOpen || conciergeOpen || batchVerifyOpen || auditDrawerOpen || activeSeatModal || pingActive
    );
    const anyModalOpenRef = useRef(false);
    anyModalOpenRef.current = anyModalOpen;

    useEffect(() => {
        if (preview || typeof window === 'undefined' || !router.isReady || !tableNumber) return undefined;
        let cancelled = false;
        let detachWedge = null;
        let stopNfc = null;
        const handleHardwareEvent = (event) => {
            if (anyModalOpenRef.current) return;
            const parsed = event?.detail;
            const code = parsed?.code || parsed?.raw || '';
            if (isDealerBadgeCode(code)) {
                event.preventDefault();
                handleBackgroundDealerBadge(code);
            }
        };
        window.addEventListener('commander-hardware-scan', handleHardwareEvent);
        Promise.all([
            import('../../../src/lib/commander/hardwareWedge'),
            import('../../../src/lib/commander/nfcReader'),
        ]).then(([hw, nfc]) => {
            if (cancelled) return;
            detachWedge = hw.attachWindowHardwareWedge({
                onScan: (parsed) => {
                    if (anyModalOpenRef.current) return;
                    const code = parsed?.code || parsed?.raw || '';
                    if (isDealerBadgeCode(code)) {
                        handleBackgroundDealerBadge(code);
                    }
                },
            });
            if (nfc.isWebNfcSupported()) {
                stopNfc = nfc.startNfcScan((code) => {
                    if (anyModalOpenRef.current) return;
                    if (isDealerBadgeCode(code)) {
                        handleBackgroundDealerBadge(code);
                    }
                });
            }
        }).catch(() => {});
        return () => {
            cancelled = true;
            window.removeEventListener('commander-hardware-scan', handleHardwareEvent);
            if (typeof detachWedge === 'function') detachWedge();
            if (typeof stopNfc === 'function') stopNfc();
        };
    }, [preview, router.isReady, tableNumber, handleBackgroundDealerBadge]);

    // Wave 4: Incoming Seat Hold actions (Arrived / Release)
    const handleSeatHoldAction = useCallback(async (hold, action) => {
        if (preview || !hold || holdActionBusyKey) return;
        const key = `${hold.seat_number}:${action}`;
        setHoldActionBusyKey(key);
        try {
            const res = await buildGuardedFetch()('/api/commander/floor/seat-hold-action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action,
                    waitlist_id: hold.waitlist_id || hold.id,
                    table_number: parseInt(tableNumber, 10),
                    seat_number: Number(hold.seat_number),
                }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json?.success) {
                setToastMsg({ type: 'error', text: extractErr(json, 'Seat Hold Update Failed') });
                return;
            }
            setToastMsg({
                type: 'success',
                text: action === 'hold_arrived'
                    ? `${hold.player_name || 'Player'} Seated At Seat ${hold.seat_number}`
                    : `Seat ${hold.seat_number} Hold Released`,
            });
            broadcastChange('tables');
            broadcastChange('waitlist');
            await fetchData();
        } catch {
            setToastMsg({ type: 'error', text: 'Connection Error - Try Again' });
        } finally {
            setHoldActionBusyKey('');
        }
    }, [preview, holdActionBusyKey, buildGuardedFetch, tableNumber, fetchData]);

    const callFloorToPickUp = async (seatNum, timerInfo) => {
        if (!venueId || !tableNumber) {
            setToastMsg({ type: 'error', text: 'Venue Not Ready Yet' });
            return;
        }
        if (pickupSubmitting.current || preview) return;
        pickupSubmitting.current = true;
        const action = `tablet-${tableNumber}-pickup-${seatNum}`;
        setPickupCallSeat(seatNum);
        let finishOp = null;
        try {
            const { resilientWrite, floorOperationKey, finishFloorOperation } = await loadTabletWriteHelpers();
            finishOp = finishFloorOperation;
            const wr = await resilientWrite(
                '/api/commander/floor-call',
                {
                    method: 'POST',
                    headers: {
                        'X-Idempotency-Key': floorOperationKey(venueId, action, [seatNum, timerInfo?.expiresAt]),
                    },
                    body: {
                        venue_id: venueId,
                        table_number: parseInt(tableNumber, 10),
                        seat_number: parseInt(seatNum, 10),
                        request_type: 'floor',
                        source: 'table_tablet',
                        details: {
                            notes: `Seat ${seatNum} (${timerInfo?.playerName || 'Player'}) ${timerInfo?.label || 'Away / TMW'} Expired 0:00 - Call Floor To Pick Up Chips`,
                        },
                    },
                },
                {
                    actionType: 'floor_call',
                    label: `Floor Pick Up - Table ${tableNumber} Seat ${seatNum}`,
                    fetchImpl: buildGuardedFetch(),
                }
            );
            if (!wr.ok) {
                setToastMsg({ type: 'error', text: wr.error || 'Floor Pick Up Call Failed' });
                return;
            }
            if (!wr.queuedOffline) {
                broadcastChange('floor_calls');
                broadcastChange('tables');
            }
            setToastMsg({
                type: 'success',
                text: wr.queuedOffline
                    ? `Offline - Floor Pick Up Queued For Seat ${seatNum}`
                    : `Floor Called To Pick Up Seat ${seatNum}`,
            });
        } catch {
            setToastMsg({ type: 'error', text: 'Connection Error - Try Again' });
        } finally {
            if (typeof finishOp === 'function') finishOp(venueId, action);
            pickupSubmitting.current = false;
            setPickupCallSeat(null);
        }
    };

    const toggleHouseRule = async (ruleKey, ruleLabel) => {
        if (preview || houseRuleSaving) return;
        const prevRules = { ...houseRules };
        const nextValue = !houseRules[ruleKey];
        const nextRules = { ...houseRules, [ruleKey]: nextValue };
        setHouseRules(nextRules);
        setHouseRuleSaving(ruleKey);
        try {
            const headers = buildTabletAuthHeaders({ 'Content-Type': 'application/json' });
            const res = await buildGuardedFetch()('/api/commander/tables/house-rules', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    venue_id: venueId || undefined,
                    table_id: data?.table?.id || undefined,
                    table_number: parseInt(tableNumber, 10),
                    house_rules: nextRules,
                    rules: nextRules,
                }),
            });
            const json = await res.json().catch(() => ({}));
            if (res.status === 401 || res.status === 403) {
                setHouseRules(prevRules);
                setToastMsg({ type: 'error', text: 'Enter Staff PIN To Pair Tablet For House Rules' });
                setPinValue('');
                setPinError('');
                setPinPurpose('pair');
                setPinOpen(true);
                return;
            }
            if (!res.ok || !json?.success) {
                setHouseRules(prevRules);
                setToastMsg({ type: 'error', text: extractErr(json, `Failed To Update ${ruleLabel}`) });
                return;
            }
            if (typeof window !== 'undefined' && houseRulesStorageKey) {
                try {
                    window.localStorage.setItem(houseRulesStorageKey, JSON.stringify(nextRules));
                } catch { /* ignore */ }
            }
            broadcastChange('tables');
            setToastMsg({ type: 'success', text: `${ruleLabel} ${nextValue ? 'Enabled' : 'Disabled'}` });
        } catch {
            setHouseRules(prevRules);
            setToastMsg({ type: 'error', text: `Connection Error - Failed To Update ${ruleLabel}` });
        } finally {
            setHouseRuleSaving('');
        }
    };

    const handlePrintSeatSlip = async (seatObj = null) => {
        if (printingSlip) return;
        setPrintingSlip(true);
        try {
            const activeRulesList = TABLE_HOUSE_RULE_CHIPS
                .filter((r) => houseRules[r.key])
                .map((r) => r.label);
            const [{ buildTabletSeatReceiptConfig }, { printTabletSeatSlip }] = await Promise.all([
                importWave3Overlays(),
                import('../../../src/lib/commander/receiptTemplates'),
            ]);
            const receiptConfig = buildTabletSeatReceiptConfig({
                seatObj,
                tableNum,
                gameType,
                stakes,
                occupiedCount,
                maxSeats,
                dealerName: dealer?.name || '',
                seatArr,
                seatTimers,
                activeRulesList,
                venueName,
                venueLogoUrl: data?.venue_logo_url,
            });
            const result = await printTabletSeatSlip(receiptConfig);
            if (result.method === 'direct') {
                setToastMsg({ type: 'success', text: seatObj ? `Seat ${seatObj.number} Slip Printed` : `Table ${tableNum} Seat Slip Printed` });
            } else {
                setToastMsg({
                    type: result.printed ? 'success' : 'error',
                    text: result.printed ? 'Seat Slip Sent To Browser Print Service' : 'Failed To Print Seat Slip',
                });
            }
        } catch {
            setToastMsg({ type: 'error', text: 'Failed To Print Seat Slip' });
        } finally {
            setPrintingSlip(false);
        }
    };

    /* ─── Computed Values ──────────────────────────────────────── */
    const adjustTime = useCallback((apiTimeRemaining, status) => {
        if (apiTimeRemaining == null) return null;
        if (status === 'paused' || status === 'meal_break') return Math.max(0, apiTimeRemaining);
        if (!lastFetchAt.current || !now) return Math.max(0, apiTimeRemaining);
        const elapsed = Math.max(0, Math.floor((now - lastFetchAt.current) / 1000));
        return Math.max(0, apiTimeRemaining - elapsed);
    }, [now]);

    const table = data?.table;
    const toolScope = JSON.stringify([venueId, tableNumber, tournamentId, data?.access, preview]);
    const hasLocalStaffOrDevice =
        typeof window !== 'undefined' &&
        !isRevokedRef.current &&
        Boolean(getStaffSession() || getDeviceCredential(venueId || venue || fallbackVenueId || '', tableNumber));
    const hasStaffOrDeviceAccess = data?.access === 'device' || data?.access === 'staff' || hasLocalStaffOrDevice;
    const canUseDealerTools = !preview && hasStaffOrDeviceAccess;
    const players = asArray(data?.players);
    const seatTimers = timersForSeated(storedSeatTimers, players);
    const dealer = data?.dealer;
    const maxSeats = table?.max_seats || 9;
    const { dealerPos, seatPositions } = computeSeatPositions(maxSeats);
    const gameType = (table?.game_type || 'NLH').toUpperCase();
    const stakes = table?.stakes || '';
    const tableNum = parseInt(tableNumber, 10) || 0;
    const isActive = table?.status === 'in_use';

    const currentTabletTheme = tabletTheme(data?.tablet_ops?.table_theme);
    const currentBackground = tabletBackground(data?.tablet_ops?.table_background);
    const tableTournament = { ...(data?.tournament || {}), ...(clockData?.tournament || {}) };
    const tournamentName = tableTournament.name || '';
    const currentBlind = clockData?.currentBlind || null;
    const isBreakLevel = !!currentBlind?.isBreak;
    const levelLabel = isBreakLevel
        ? (currentBlind?.label || 'Break')
        : `Level ${Number(currentBlind?.level || (clockData?.tournament?.current_level || 0) + 1).toLocaleString()}`;
    const blindsLabel = currentBlind && (currentBlind.smallBlind || currentBlind.bigBlind)
        ? `${Number(currentBlind.smallBlind || 0).toLocaleString()} / ${Number(currentBlind.bigBlind || 0).toLocaleString()}${currentBlind.ante ? `, Ante ${Number(currentBlind.ante).toLocaleString()}` : ''}`
        : '';
    const levelRemaining = (() => {
        const a = clockAnchorRef.current;
        if (a.remaining === null || a.remaining === undefined) return null;
        if (!a.running || !now) return a.remaining;
        return Math.max(0, a.remaining - Math.max(0, Math.floor((now - a.at) / 1000)));
    })();

    const seatArr = Array.from({ length: maxSeats }, (_, i) => {
        const seatNum = i + 1;
        const player = players.find(p => p.seat_number === seatNum);
        return { number: seatNum, player: player || null };
    });
    const occupiedCount = seatArr.filter(s => s.player).length;
    const firstOpenSeat = seatArr.find(s => !s.player)?.number || 1;
    const unverifiedCount = seatArr.filter(s => isSeatPendingVerification(s.player)).length;
    const batchVerifiableCount = seatArr.filter((s) => (
        s.player && (
            isSeatPendingVerification(s.player)
            || s.player.absent_marked === true
            || s.player.incoming_move === true
        )
    )).length;
    const outgoingMoveOrders = asArray(data?.outgoing_move_orders);
    const incomingHoldsBySeat = new Map(
        asArray(data?.incoming_holds)
            .filter((h) => h && Number(h.seat_number) > 0)
            .map((h) => [Number(h.seat_number), h])
    );
    const copy = tabletLang === 'es' ? TABLET_LABEL_ES : TABLET_LABEL_EN;
    const hasStaffSess = Boolean(typeof window !== 'undefined' && getStaffSession());
    const expiredSeatTimers = Object.entries(seatTimers)
        .map(([seatKey, info]) => {
            const remSec = now && info?.expiresAt
                ? Math.max(0, Math.ceil((info.expiresAt - now) / 1000))
                : (info?.durationSec ?? 0);
            return { seatNum: parseInt(seatKey, 10), info, remSec };
        })
        .filter((item) => Number.isFinite(item.seatNum) && now !== null && item.remSec <= 0);

    // Build smooth continuous marquee track (repeat at least 4x so 1-item tracks never jump)
    const rawTickerItems = [
        ...announcements.map(a => `${a.priority === 'urgent' ? 'URGENT: ' : ''}${a.title || a.message || 'Announcement'}`),
        ...promotions.map(p => `${p.title || p.name || 'Promotion'}`),
    ];
    if (rawTickerItems.length === 0) rawTickerItems.push(`Welcome To ${venueName || 'The Poker Room'}`);
    const repeatCount = rawTickerItems.length < 3 ? 4 : 2;
    const marqueeTrack = Array.from({ length: repeatCount }).flatMap(() => rawTickerItems);

    const visibleDirectives = activeDirectives.filter((d) => d && d.id && !ackedDirectiveIds[d.id]);

    if (!tableNumber) return null;

    const syncBridge = <TabletSyncBridge venueId={venueId} onRefetch={onTabletSyncRefetch} options={TABLET_SYNC_OPTIONS} />;

    if (loading) return (
        <>
        {syncBridge}
        <main style={screenStyle}>
            <Head><title>Table {tableNumber} | Tablet</title></Head>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
                <div style={{ width: 48, height: 48, border: '4px solid #1054AE', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
                <div style={{ color: '#9FB3C8', fontSize: 16.5, fontWeight: 600 }}>Loading Table {tableNumber}...</div>
            </div>
            <InlineStyle css={`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`} />
        </main>
        </>
    );

    return (
        <>
            {syncBridge}
            {!preview && table && (
                <MysteryChestOverlay role="table" released={!tournamentId}
                    tournamentId={(table.tournament_type || tableTournament.tournament_type || clockData?.payouts?.tournament_type) === 'mystery_bounty' ? tournamentId : null}
                    tableNumber={tableNum} venueId={venueId} request={buildGuardedFetch()} />
            )}
            <Head>
                <title>Table {tableNum} | {venueName || 'Tablet'}</title>
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                <meta name="robots" content="noindex, nofollow" />
            </Head>

            <div className="tt-premium" data-tablet-theme={currentTabletTheme} data-tablet-power-mode={powerProfile.mode} style={screenStyle} onClickCapture={handleTabletControlFeedback}>
                <div ref={toolsBarRef} style={{ position: 'relative', zIndex: 30 }}>
                    <TabletStatusStrip
                        syncStatus={syncStatus}
                        isOnline={isOnline}
                        queuedCount={queuedActionsCount}
                        lastSyncedAtMs={lastSyncedAtMs}
                        nowMs={now}
                        highHandTicker={data?.high_hand_ticker || highHand}
                        isTournamentTable={isTournamentTable}
                        lang={tabletLang}
                        onChangeLang={(next) => { langInitRef.current = true; setTabletLang(next); }}
                        dealerHandoffBanner={dealerHandoffBanner}
                        onDismissDealerHandoff={() => setDealerHandoffBanner(null)}
                        outgoingMoveOrders={outgoingMoveOrders}
                        venueName={venueName}
                        venueLogoUrl={data?.venue_logo_url}
                        tableNum={tableNum}
                        onNotify={setToastMsg}
                    />
                    {isTournamentTable && <DealerStrings groups={data?.dealer_strings} current={tableNum} />}
                    {/* Feeder line (paired tablet or staff only; the public view carries no feeder_status) */}
                    {!isTournamentTable && data?.feeder_status && <TabletFeederPanel status={data.feeder_status} />}
                    {!isTournamentTable && (data?.absent_timers?.length > 0 || data?.live_pit_alerts?.has_active_alert || data?.access === 'staff') && (
                        <TabletLivePitAlertsBanner
                            venueId={venueId}
                            tableNumber={tableNum}
                            players={players}
                            absentTimers={data?.absent_timers}
                            livePitAlerts={data?.live_pit_alerts}
                            canManage={data?.access === 'staff'}
                            onRefresh={fetchData}
                            onNotify={setToastMsg}
                        />
                    )}
                    {(!isOnline || justReconnected) && (
                        <div
                            role="status"
                            aria-live="polite"
                            data-testid="tablet-connection-strip"
                            style={{
                                padding: '8px 16px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 8,
                                fontSize: 13,
                                fontWeight: 800,
                                background: !isOnline ? 'rgba(239,68,68,0.22)' : 'rgba(16,84,174,0.2)',
                                borderBottom: `2px solid ${!isOnline ? '#EF4444' : '#1054AE'}`,
                                color: !isOnline ? '#FCA5A5' : '#F2F7FF',
                            }}
                        >
                            {!isOnline ? <WifiOff size={15} aria-hidden="true" /> : <Wifi size={15} aria-hidden="true" />}
                            <span>{!isOnline ? 'Offline - Queued Actions Will Sync' : 'Reconnected - Syncing Table'}</span>
                        </div>
                    )}
                    {visibleDirectives.length > 0 && (
                        <TabletWave3Overlays
                            mode="banner"
                            tableNum={tableNum}
                            preview={preview}
                            visibleDirectives={visibleDirectives}
                            ackingDirectiveId={ackingDirectiveId}
                            onAcknowledgeDirective={acknowledgeDirective}
                        />
                    )}
                    {canUseDealerTools && (
                        <TabletFloorToolsBar
                            venueId={venue || table?.venue_id || getVenueId()}
                            tableNumber={tableNum}
                            maxSeats={maxSeats}
                            sessions={players}
                            scannerEnabled={!preview && !anyModalOpen}
                            onCardScanned={(scan) => {
                                if (preview || !canUseDealerTools || !scan?.value) return;
                                if (isDealerBadgeCode(scan.value)) {
                                    handleBackgroundDealerBadge(scan.value);
                                    return;
                                }
                                const isStaffFeltScan = scan?.kind === 'staff_badge' || /^(?:STAFF|DLR)-/i.test(String(scan?.value || ''));
                                setSeatScanTarget(isStaffFeltScan || isTournamentTable ? null : firstOpenSeat);
                                setSeatScanInitialCode(scan.value);
                                setSeatScanIntent(isStaffFeltScan ? 'dealer' : 'auto');
                                setSeatScanOpen(true);
                            }}
                            onSessionUpdated={() => {
                                try {
                                    broadcastChange('sessions');
                                    broadcastChange('tables');
                                } catch { /* non-fatal */ }
                                fetchData();
                            }}
                        />
                    )}
                </div>
                <main className="tt-mounted">
                {/* Normal-Flow Table Controls Row: House Rules + Unified Sit Player / Concierge / Print / Service / Audit / Dealer */}
                <div
                    className="cmd-tablet-toolbar-row"
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '6px 12px',
                        padding: '6px 14px',
                        flexShrink: 0,
                        zIndex: 25,
                        background: 'rgba(6,19,33,0.92)',
                        borderBottom: '1px solid rgba(16,84,174,0.22)',
                    }}
                >
                {/* Left: Compact Table House Rules Toggle Chips (paired/staff mode only) */}
                <div className="cmd-tablet-rule-tools" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {hasStaffOrDeviceAccess && TABLE_HOUSE_RULE_CHIPS.map((rule) => {
                        const active = Boolean(houseRules[rule.key]);
                        return (
                            <SatinButton variant={active ? 'primary' : 'secondary'}
                                key={rule.key}
                                type="button"
                                disabled={preview || !canUseDealerTools || Boolean(houseRuleSaving)}
                                onClick={() => toggleHouseRule(rule.key, rule.label)}
                                aria-pressed={active}
                                style={{ padding: '6px 10px', borderRadius: 999, border: `1px solid ${active ? '#1054AE' : '#445E77'}`, color: active ? '#F2F7FF' : '#BDD0E2', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                            >
                                {rule.label}
                            </SatinButton>
                        );
                    })}
                </div>

                {/* Right: Unified Sit Player + QR Table Concierge + Print Seat Slip + Service + Audit + PIN Dealer Switch */}
                <div className="cmd-tablet-action-tools" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <TabletFeedbackControls />
                    <TablePresenceQrBadge
                        tableId={table?.id || null}
                        tableNumber={tableNum}
                        venueId={venueId}
                        preview={preview}
                        fetchFn={buildGuardedFetch()}
                    />
                    {hasStaffOrDeviceAccess && (
                        <>
                            <SatinButton variant="primary"
                                type="button"
                                disabled={preview}
                                onClick={() => { setSeatScanInitialCode(''); setSeatScanTarget(isTournamentTable ? null : firstOpenSeat); setSeatScanIntent('auto'); setSeatScanOpen(true); }}
                                aria-label={isTournamentTable ? 'Verify Player' : 'Sit Player By QR Camera'}
                                className="tt-tool-btn tt-tool-btn--pri"
                            >
                                <QrCode size={14} color="currentColor" /> {isTournamentTable ? copy.verifyPlayer : copy.sitPlayer}
                            </SatinButton>
                            <SatinButton variant="secondary"
                                type="button"
                                disabled={preview}
                                data-testid="tablet-dealer-scan-in-btn"
                                onClick={() => { setSeatScanTarget(null); setSeatScanInitialCode(''); setSeatScanIntent('dealer'); setSeatScanOpen(true); }}
                                aria-label="Dealer Scan-In"
                                className="tt-tool-btn"
                            >
                                <QrCode size={14} color="#1054AE" /> Dealer Scan-In
                            </SatinButton>
                            {canUseDealerTools && (
                                <TabletDealerActions key={toolScope} players={players} tableNumber={tableNumber}
                                    tournamentId={isTournamentTable ? tournamentId : null}
                                    clock={clockData?.clock} levelRemaining={levelRemaining}
                                    fetchFn={buildGuardedFetch()} stats={clockData?.stats}
                                    onSaved={() => { broadcastChange('tournaments'); broadcastChange('tables'); fetchData(); }} />
                            )}
                            <SatinButton variant="secondary"
                                type="button"
                                disabled={preview}
                                onClick={() => setConciergeOpen(true)}
                                aria-label="QR Table Concierge"
                                className={conciergeCount > 0 ? 'tt-tool-btn tt-tool-btn--pri' : 'tt-tool-btn'}
                            >
                                <QrCode size={14} color="#1054AE" /> QR Table Concierge
                                {conciergeCount > 0 && (
                                    <span className="tt-tool-badge">{conciergeCount}</span>
                                )}
                            </SatinButton>
                            <SatinButton variant="secondary"
                                type="button"
                                disabled={preview || printingSlip}
                                onClick={() => handlePrintSeatSlip(null)}
                                aria-label="Print Seat Slip"
                                className="tt-tool-btn"
                            >
                                <Printer size={14} color="#1054AE" /> Print Seat Slip
                            </SatinButton>
                            <SatinButton variant="secondary"
                                type="button"
                                data-tablet-action="service"
                                onClick={() => { setServiceType('food'); setServiceSeat(''); setServiceOpen(true); }}
                                className="tt-tool-btn"
                            >
                                <TabletActionIcon action="service" state={serviceBusy ? 'busy' : serviceOpen ? 'active' : 'idle'} /> {copy.service}
                            </SatinButton>
                        </>
                    )}
                    <SatinButton variant="secondary"
                        type="button"
                        disabled={preview}
                        onClick={() => {
                            if (auditStaffSession) {
                                setAuditDrawerOpen(true);
                            } else {
                                setPinValue('');
                                setPinError('');
                                setPinPurpose('audit');
                                setPinOpen(true);
                            }
                        }}
                        aria-label="Table Audit Log"
                        className="tt-tool-btn"
                    >
                        <Lock size={14} color="#1054AE" /> {copy.audit}
                    </SatinButton>
                    <SatinButton variant="secondary"
                        type="button"
                        disabled={preview}
                        onClick={() => { setPlayerActionTarget(null); setPinValue(''); setPinError(''); setPinPurpose('dealer'); setPinOpen(true); }}
                        aria-label="Switch To Dealer Mode"
                        title="Switch To Dealer Mode (PIN Required)"
                        className="tt-tool-btn"
                    >
                        <Lock size={14} /> Dealer
                    </SatinButton>
                    {!preview && !isFullscreen && (
                        <SatinButton variant="secondary"
                            type="button"
                            onClick={() => {
                                const el = document.documentElement;
                                if (el?.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).catch(() => el.requestFullscreen().catch(() => {}));
                                else if (el?.webkitRequestFullscreen) el.webkitRequestFullscreen();
                            }}
                            aria-label="Enter Full Screen"
                            className="tt-tool-btn tt-tool-btn--pri"
                        >
                            <Maximize2 size={14} /> Full Screen
                        </SatinButton>
                    )}
                    {!preview && data?.access === 'public' && (
                        <SatinButton variant="primary"
                            type="button"
                            onClick={() => { setPinValue(''); setPinError(''); setPinPurpose('pair'); setPinOpen(true); }}
                            aria-label="Pair This Tablet"
                            title="This Tablet Is Not Paired - Names Are Shortened Until A Staff PIN Pairs It"
                            className="tt-tool-btn tt-tool-btn--pri"
                        >
                            <Lock size={14} /> Pair Tablet
                        </SatinButton>
                    )}
                </div>
                </div>

                <div className="tt-game">
                {!isTournamentTable && canUseDealerTools && <CashAlerts players={players.filter((player) => player.has_time_clock === true)} adjustTime={adjustTime} />}
                {/* Load tournament-only panels when the roster identifies a tournament. */}
                {isTournamentTable && (
                    <>
                        <div className="mb-2 flex justify-end">
                            <IcmChopButton
                                surface="table-tablet"
                                remainingPlayers={Number(tableTournament.players_remaining ?? players.length)}
                                paidPlaces={Number(tableTournament.places_paid ?? (Array.isArray(tableTournament.payout_structure) ? tableTournament.payout_structure.length : 0))}
                                status={tableTournament.status}
                                tournamentId={tournamentId}
                                tournamentName={tournamentName || 'Tournament'}
                                players={players}
                                remainingPrizes={Array.isArray(tableTournament.payout_structure) ? tableTournament.payout_structure.map((s) => Number(s?.amount ?? s) || 0) : []}
                                expectedTotalChips={Number(tableTournament.total_chips_in_play || 0)}
                                onCommitted={() => { fetchData?.(); }}
                            />
                        </div>
                        <TabletTournamentPanels
                        isTournamentTable={isTournamentTable}
                        venueName={venueName}
                        tableNum={tableNum}
                        tableTournament={tableTournament}
                        tournamentName={tournamentName}
                        unverifiedCount={unverifiedCount}
                        batchVerifiableCount={batchVerifiableCount}
                        preview={preview}
                        setBatchVerifyOpen={setBatchVerifyOpen}
                        copy={copy}
                        isBreakLevel={isBreakLevel}
                        levelLabel={levelLabel}
                        blindsLabel={blindsLabel}
                        levelRemaining={levelRemaining}
                        formatTime={formatTime}
                        isTabletH4hActive={isTabletH4hActive}
                        h4hState={h4hState}
                        h4hBusy={h4hBusy}
                        toggleTabletHandForHand={toggleTabletHandForHand}
                    />
                    </>
                )}

                {/* Automatic Red Escalation Alert - Away / TMW & Meal Lock Timer Expired (0:00) */}
                {canUseDealerTools && expiredSeatTimers.length > 0 && (
                    <TabletExpiredTimersAlert
                        expiredSeatTimers={expiredSeatTimers}
                        toolsBarH={toolsBarH}
                        isTournamentTable={isTournamentTable}
                        preview={preview}
                        pickupCallSeat={pickupCallSeat}
                        onCallFloorToPickUp={callFloorToPickUp}
                        onClearSeatTimer={clearSeatTimer}
                    />
                )}

                {/* ── Table Visual (full height) ─────────── */}
                {loadError && !data ? (
                    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
                        <LoadError message={loadError} onRetry={() => { setLoading(true); fetchData(); }} />
                    </div>
                ) : (
                <div className="tt-felt-area" style={currentBackground && currentBackground !== 'black-diamond' ? tabletRoomStyle(currentBackground) : undefined}>
                    <div style={{ flex: 1, minWidth: 0, minHeight: 0, containerType: 'size', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <div style={{ width: 'min(100cqw, 1480px, 156cqh)', position: 'relative' }}>
                        <div className="tt-landscape" data-dark-surface="" style={clubArenaRoomStyle({ backgroundColor: 'transparent', backgroundImage: 'none', position: 'relative', width: '100%', paddingBottom: '64%', borderRadius: 16 })}>
                            <div className={SEAT_BOX_CLASS} style={{ ...SEAT_BOX_STYLE, position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: '1 / 1', marginTop: '-18%' }}>
                                <ClubArenaTableFelt tabletTheme={currentTabletTheme} />

                                {/* Center info + High Hand & Waitlist Pills */}
                                <div className="ca-seat-center" style={{
                                    position: 'absolute', top: '50%', left: '50%',
                                    transform: 'translate(-50%, -50%)', zIndex: 1, pointerEvents: 'none', textAlign: 'center'
                                }}>
                                    <TabletFeltIdentity venueName={venueName} tournament={tableTournament} tournamentName={tournamentName} isTournament={isTournamentTable} gameName={gameType} stakes={stakes} gameTitle={table?.game_title}>
                                    {isTournamentTable ? (
                                        <>
                                            <div style={{ fontSize: sp(22, 11), color: 'rgba(255,255,255,0.8)', marginTop: 4, fontWeight: 700 }}>
                                                {levelLabel}
                                            </div>
                                            {!isBreakLevel && blindsLabel && (
                                                <div style={{ fontSize: sp(20, 10), color: 'rgba(255,255,255,0.65)', marginTop: 2, fontWeight: 700 }}>
                                                    {blindsLabel}
                                                </div>
                                            )}
                                            <div style={{ fontSize: sp(14, 9), color: 'rgba(255,255,255,0.5)', marginTop: 8, fontWeight: 600, letterSpacing: 1 }}>
                                                {Number(occupiedCount).toLocaleString()} At This Table
                                            </div>
                                        </>
                                    ) : (
                                        <>
                                            {!isActive && (
                                                <div style={{ fontSize: sp(14, 9), color: '#F2F7FF', fontWeight: 700, marginTop: 6, textTransform: 'uppercase', letterSpacing: 1 }}>
                                                    Table Open
                                                </div>
                                            )}
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                                                {highHand && (
                                                    <span style={{
                                                        display: 'inline-flex', alignItems: 'center', gap: 5,
                                                        padding: '4px 10px', borderRadius: 999,
                                                        background: 'rgba(16, 84, 174,0.16)', border: '1px solid rgba(16, 84, 174,0.45)',
                                                        fontSize: sp(12, 9), fontWeight: 700, color: '#F2F7FF'
                                                    }}>
                                                        <Trophy size={12} /> High Hand: {highHand.notes || highHand.cards || 'Active'}{highHand.prize_amount ? ` ($${Number(highHand.prize_amount).toLocaleString()})` : ''}
                                                    </span>
                                                )}
                                                {waitlistCount > 0 && (
                                                    <span style={{
                                                        display: 'inline-flex', alignItems: 'center', gap: 5,
                                                        padding: '4px 10px', borderRadius: 999,
                                                        background: 'rgba(16, 84, 174,0.2)', border: '1px solid rgba(16, 84, 174,0.4)',
                                                        fontSize: sp(12, 9), fontWeight: 700, color: '#F2F7FF'
                                                    }}>
                                                        <Users size={12} /> {waitlistCount} Waiting
                                                    </span>
                                                )}
                                            </div>
                                        </>
                                    )}
                                    </TabletFeltIdentity>
                                </div>

                                {/* Dealer badge (tap to scan in incoming dealer with handoff summary) */}
                                <div
                                    role={!canUseDealerTools ? undefined : 'button'}
                                    tabIndex={!canUseDealerTools ? undefined : 0}
                                    aria-label={!canUseDealerTools ? undefined : 'Scan Dealer In'}
                                    onClick={!canUseDealerTools ? undefined : () => { setSeatScanTarget(null); setSeatScanInitialCode(''); setSeatScanIntent('dealer'); setSeatScanOpen(true); }}
                                    onKeyDown={!canUseDealerTools ? undefined : (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSeatScanTarget(null); setSeatScanInitialCode(''); setSeatScanIntent('dealer'); setSeatScanOpen(true); } }}
                                    className={seatClass(50, 'ca-seat--dealer')}
                                    style={{
                                        position: 'absolute', top: dealerPos.top, left: dealerPos.left,
                                        transform: 'translate(-50%, -50%)', textAlign: 'center', width: sp(100, 40), zIndex: 3,
                                        display: 'flex', flexDirection: 'column', alignItems: 'center',
                                        cursor: !canUseDealerTools ? 'default' : 'pointer',
                                    }}
                                >
                                    <div className="ca-seat__avatar" style={clubArenaDealerPuckStyle(sp(64, 22))}>
                                        <SeatPortrait player={{ avatar_url: dealer?.photo_url }} />
                                    </div>
                                    <div className="ca-seat__text" style={{ overflow: 'hidden' }}>
                                        <span className="tt-dealer-label">Dealer</span>
                                        <div className="ca-seat__name" style={{ fontSize: sp(13, 8), fontWeight: 700, color: dealer ? '#F2F7FF' : '#9FB3C8', maxWidth: sp(110, 40), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {dealer?.name || 'No Dealer'}
                                        </div>
                                        {canUseDealerTools && <div className="ca-seat__meta">Tap To Scan</div>}
                                    </div>
                                    {dealer?.started_at && (() => {
                                        const startMs = Date.parse(dealer.started_at);
                                        if (!Number.isFinite(startMs)) return null;
                                        const mins = Math.max(0, Math.floor((now - startMs) / 60000));
                                        // Red once the push is 10+ minutes late or a double down, on the
                                        // room's saved down length (same rule as Dealer Rotation).
                                        const downState = classifyDown(mins, dealer.down_minutes).state;
                                        const lateDown = downState === 'late' || downState === 'double';
                                        return (
                                            <span style={{ fontSize: sp(10, 7), fontWeight: 700, color: lateDown ? '#EF4444' : '#BDD0E2', marginTop: 1 }}>
                                                {formatDownClock(mins)}
                                            </span>
                                        );
                                    })()}
                                </div>

                                {/* Seat badges (including Paused, Meal Break, Missed Blinds) */}
                                {seatArr.slice(0, seatPositions.length).map((seat, idx) => {
                                    const pos = seatPositions[idx];
                                    const isOccupied = !!seat.player;
                                    const fullName = seat.player?.player_name || '';
                                    const leftPct = parseFloat(pos.left);
                                    const badgeTransform = 'translate(-50%, -50%)';
                                    const badgeDirection = 'column';

                                    const pStatus = seat.player?.status || seat.player?.session_status || 'active';
                                    const isPaused = pStatus === 'paused';
                                    const isMealBreak = pStatus === 'meal_break';
                                    const missedBlinds = Number(seat.player?.missed_blinds) || 0;
                                    const hasTimeClock = seat.player?.has_time_clock === true;

                                    let timerText = null, timerColor = null, timerUrgent = false;
                                    if (isOccupied && hasTimeClock && seat.player?.time_remaining != null) {
                                        const rem = adjustTime(seat.player.time_remaining, pStatus);
                                        timerText = (rem <= 0 && !isPaused && !isMealBreak) ? 'EXPIRED' : formatTime(rem);
                                        timerColor = getTimerColor(rem, pStatus);
                                        timerUrgent = cashClockUrgent(seat.player, rem, pStatus);
                                    }

                                    const isExpired = hasTimeClock && !isPaused && !isMealBreak && seat.player?.is_expired;
                                    const isCritical = hasTimeClock && !isPaused && !isMealBreak && seat.player?.is_critical;
                                    const isPendingVerify = isSeatPendingVerification(seat.player);
                                    const isIncomingMove = Boolean(seat.player?.incoming_move === true);
                                    const isAbsentBlinded = Boolean(seat.player?.absent_marked === true);
                                    const seatEntryId = seat.player?.entry_id || seat.player?.id || '';
                                    const isSyncingVerify = Boolean(seatEntryId && pendingSyncEntryIds.has(String(seatEntryId)));
                                    const incomingHold = !isOccupied ? (incomingHoldsBySeat.get(seat.number) || null) : null;
                                    const holdExpiresMs = incomingHold?.hold_expires_at ? Date.parse(incomingHold.hold_expires_at) : NaN;
                                    const holdRemSec = Number.isFinite(holdExpiresMs) && now !== null
                                        ? Math.max(0, Math.ceil((holdExpiresMs - now) / 1000))
                                        : null;
                                    const holdExpired = Boolean(incomingHold && Number.isFinite(holdExpiresMs) && now !== null && holdRemSec <= 0);
                                    const isMustMoveHold = Boolean(incomingHold && (incomingHold.is_must_move || incomingHold.source === 'must_move'));
                                    const seatAwayTimer = seatTimers[String(seat.number)] || null;
                                    const seatAwayRem = seatAwayTimer && now !== null
                                        ? Math.max(0, Math.ceil((seatAwayTimer.expiresAt - now) / 1000))
                                        : null;
                                    const seatAwayExpired = Boolean(seatAwayTimer && seatAwayRem !== null && seatAwayRem <= 0);
                                    const borderColor = seatAwayExpired || holdExpired || isAbsentBlinded
                                        ? '#EF4444'
                                        : isPendingVerify
                                            ? '#FCA5A5'
                                            : (seatAwayTimer || incomingHold || isIncomingMove)
                                                ? '#1054AE'
                                                : isOccupied
                                                    ? (isExpired ? '#EF4444' : isPaused ? '#1054AE' : isMealBreak ? '#1054AE' : isCritical ? '#EF4444' : seat.player?.is_tournament_player && seat.player?.verified === true ? '#F2F7FF' : 'rgba(16, 84, 174,0.55)')
                                                    : 'rgba(68,94,119,0.5)';
                                    const activateSeat = () => {
                                        if (!canUseDealerTools) return;
                                        if (isOccupied) {
                                            setActiveSeatModal(seat);
                                        } else if (isTournamentTable) {
                                            // An open tournament seat is sold at the cage; nobody is added from the table.
                                        } else if (preview) {
                                            setToastMsg({ type: 'error', text: 'Preview Mode. Open This Table On Its Own Tablet To Seat A Player.' });
                                        } else if (incomingHold) {
                                            setToastMsg({ type: 'error', text: `Seat ${seat.number} Is Held For ${incomingHold.player_name || 'An Incoming Player'}. Tap Arrived Or Release First.` });
                                        } else {
                                            setSeatScanInitialCode('');
                                            setSeatScanIntent('auto');
                                            setSeatScanOpen(true);
                                        }
                                    };

                                    return (
                                        <div
                                            key={seat.number}
                                            className={seatClass(leftPct)} data-seat={seat.number}
                                            data-empty={!isOccupied ? 'true' : 'false'}
                                            {...playerPress(`player:${seat.number}:${seat.player?.session_id || seat.player?.occupancy_id || seat.player?.entry_id || ''}`, () => openPlayerActions(seat), preview || !isOccupied)}
                                            data-rail={pos.top === "41%" ? "upper" : pos.top === "59%" ? "lower" : undefined}
                                            role={!isOccupied && isTournamentTable ? undefined : isPendingVerify ? 'group' : 'button'}
                                            tabIndex={!isOccupied && isTournamentTable ? undefined : isOccupied || !preview ? 0 : -1}
                                            title={isOccupied ? 'Hold For Player Actions (Staff PIN Required)' : undefined}
                                            aria-label={isOccupied
                                                ? `Seat ${seat.number} - ${fullName}${isPendingVerify ? ' - Awaiting Arrival Check' : ''}`
                                                : isTournamentTable ? undefined : `Seat ${seat.number} Open - Scan Player QR`}
                                            onClick={() => {
                                                if (!isOccupied && !isTournamentTable && !preview && !incomingHold) {
                                                    setSeatScanTarget(seat.number);
                                                }
                                                activateSeat();
                                            }}
                                            onKeyDown={(e) => {
                                                if (isOccupied && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) {
                                                    e.preventDefault();
                                                    openPlayerActions(seat);
                                                    return;
                                                }
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                    e.preventDefault();
                                                    if (!isOccupied && !isTournamentTable && !preview && !incomingHold) {
                                                        setSeatScanTarget(seat.number);
                                                    }
                                                    activateSeat();
                                                }
                                            }}
                                            style={{
                                            position: 'absolute', top: pos.top, left: pos.left,
                                            '--tt-seat-border': (seatAwayExpired || holdExpired || isAbsentBlinded || isPendingVerify || isExpired || isCritical) ? borderColor : undefined,
                                            transform: badgeTransform, zIndex: 6,
                                            display: 'flex', flexDirection: badgeDirection, alignItems: 'center', gap: sp(10, 3),
                                            background: (isExpired || seatAwayExpired)
                                                ? 'rgba(239,68,68,0.18)'
                                                : isPendingVerify
                                                    ? 'rgba(239,68,68,0.12)'
                                                    : 'rgba(10,24,41,0.92)',
                                            borderRadius: sp(14, 6),
                                            padding: `${sp(6, 2)} ${sp(12, 4)} ${sp(6, 2)} ${sp(6, 2)}`,
                                            border: `2px solid ${borderColor}`,
                                            backdropFilter: 'blur(8px)',
                                            minWidth: sp(90, 30),
                                            cursor: isOccupied || (!preview && !isTournamentTable) ? 'pointer' : 'default',
                                            animation: (isExpired || seatAwayExpired) ? 'pulse-border 1.5s ease-in-out infinite' : 'none'
                                        }}>
                                            <span className="tt-seat-number" aria-hidden="true">{seat.number}</span>
                                            {/* Avatar circle */}
                                            <div className="ca-seat__avatar" style={{
                                                position: 'relative',
                                                width: sp(60, 20), height: sp(60, 20), borderRadius: '50%', flexShrink: 0,
                                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                background: isOccupied
                                                    ? (isPendingVerify ? '#2A0A0A' : 'var(--sd-cobalt, #1054AE)')
                                                    : 'rgba(255,255,255,0.06)',
                                                border: `2px solid ${borderColor}`
                                            }}>
                                                {isOccupied ? (
                                                    <SeatPortrait player={seat.player} seat={seat.number} />
                                                ) : !isTournamentTable && (
                                                    <span className="tt-open-plus" aria-hidden="true">+</span>
                                                )}
                                                {isOccupied && missedBlinds > 0 && (
                                                    <span style={{
                                                        position: 'absolute', top: -4, right: -4,
                                                        padding: '1px 5px', borderRadius: 999,
                                                        background: '#DC2626', color: '#fff',
                                                        fontSize: sp(10, 7), fontWeight: 900,
                                                        border: '2px solid #040D18'
                                                    }}>
                                                        MB {missedBlinds}
                                                    </span>
                                                )}
                                            </div>
                                            {/* Name + Status Badges + Timer */}
                                            <div className="ca-seat__text" style={{ overflow: 'hidden', textAlign: 'center' }}>
                                                <div className="ca-seat__name" style={{
                                                    fontSize: sp(15, 9), fontWeight: 600, lineHeight: 1.2,
                                                    color: (isOccupied || incomingHold) ? '#F2F7FF' : '#9FB3C8',
                                                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                                    maxWidth: sp(140, 40)
                                                }}>
                                                    {isOccupied ? fullName : incomingHold ? (incomingHold.player_name || 'Incoming Player') : copy.open}
                                                </div>
                                                {isOccupied && seat.player?.earned_tier && (
                                                    <div style={{ display: 'flex', justifyContent: 'center', marginTop: 2 }}>
                                                        <EarnedTierBadge badge={seat.player.earned_tier} fontSize={sp(10, 7)} maxWidth={sp(120, 40)} />
                                                    </div>
                                                )}
                                                {incomingHold && (
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2 }}>
                                                        <span style={{
                                                            fontSize: sp(10, 7), fontWeight: 900,
                                                            color: holdExpired ? '#FCA5A5' : '#F2F7FF',
                                                            textTransform: 'uppercase', letterSpacing: 0.4,
                                                        }}>
                                                            {isMustMoveHold ? 'Must Move' : 'Incoming - Waitlist'} · {holdExpired ? copy.holdExpired : holdRemSec !== null ? `${formatTime(holdRemSec)} Hold` : 'Hold'}
                                                        </span>
                                                        {canUseDealerTools && (
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                                                                <SatinButton
                                                                    variant="primary"
                                                                    size="sm"
                                                                    disabled={preview || Boolean(holdActionBusyKey)}
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        handleSeatHoldAction(incomingHold, 'hold_arrived');
                                                                    }}
                                                                    style={{ minHeight: 44, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                                                                >
                                                                    {copy.arrived}
                                                                </SatinButton>
                                                                {(holdExpired || hasStaffSess) && (
                                                                    <SatinButton
                                                                        variant="danger"
                                                                        size="sm"
                                                                        disabled={preview || Boolean(holdActionBusyKey)}
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            handleSeatHoldAction(incomingHold, 'hold_release_expired');
                                                                        }}
                                                                        style={{ minHeight: 44, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                                                                    >
                                                                        {copy.release}
                                                                    </SatinButton>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                                {isOccupied && (isPaused || isMealBreak) && (
                                                    <div className="ca-seat__meta" style={{
                                                        fontSize: sp(11, 8), fontWeight: 800,
                                                        color: '#F2F7FF',
                                                        textTransform: 'uppercase', letterSpacing: 0.5, lineHeight: 1.2
                                                    }}>
                                                        {isMealBreak ? 'Meal Break' : hasTimeClock ? 'Paused' : 'Away'}
                                                    </div>
                                                )}
                                                {(isPendingVerify || isIncomingMove || isAbsentBlinded) && (
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2, justifyContent: 'center', flexWrap: 'wrap' }}>
                                                        {isIncomingMove && (
                                                            <span style={{
                                                                fontSize: sp(10, 7), fontWeight: 900,
                                                                color: '#F2F7FF', background: 'rgba(16,84,174,0.35)',
                                                                border: '1px solid #1054AE', borderRadius: 4, padding: '1px 4px',
                                                                textTransform: 'uppercase', letterSpacing: 0.3,
                                                            }}>
                                                                {copy.incomingMove}
                                                            </span>
                                                        )}
                                                        {isAbsentBlinded && (
                                                            <span style={{
                                                                fontSize: sp(10, 7), fontWeight: 900,
                                                                color: '#FCA5A5', background: 'rgba(239,68,68,0.22)',
                                                                border: '1px solid #EF4444', borderRadius: 4, padding: '1px 4px',
                                                                textTransform: 'uppercase', letterSpacing: 0.3,
                                                            }}>
                                                                {copy.blindedOff}
                                                            </span>
                                                        )}
                                                        {isPendingVerify && !isIncomingMove && !isAbsentBlinded && (
                                                            <span style={{
                                                                fontSize: sp(10, 7), fontWeight: 900,
                                                                color: '#FCA5A5', textTransform: 'uppercase', letterSpacing: 0.4,
                                                            }}>
                                                                {copy.pendingVerify}
                                                            </span>
                                                        )}
                                                        {isSyncingVerify ? (
                                                            <span
                                                                data-testid="seat-syncing-badge"
                                                                style={{
                                                                    fontSize: 10, fontWeight: 800,
                                                                    padding: '2px 7px', borderRadius: 6,
                                                                    background: 'rgba(16,84,174,0.28)',
                                                                    border: '1px solid #1054AE',
                                                                    color: '#F2F7FF',
                                                                }}
                                                            >
                                                                {copy.syncing}
                                                            </span>
                                                        ) : canUseDealerTools ? (
                                                            <SatinButton
                                                                variant="primary"
                                                                size="sm"
                                                                disabled={preview || verifyingEntryId === seatEntryId}
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    verifyTournamentPlayer(seat.player);
                                                                }}
                                                                onKeyDown={(e) => e.stopPropagation()}
                                                                aria-label={`Verify ${fullName} At Seat ${seat.number}`}
                                                                style={{ padding: '2px 8px', minHeight: 24, fontSize: 11, fontWeight: 800, borderRadius: 6 }}
                                                            >
                                                                {verifyingEntryId === seatEntryId ? '...' : copy.verify}
                                                            </SatinButton>
                                                        ) : null}
                                                    </div>
                                                )}
                                                {seatAwayTimer && seatAwayRem !== null && (
                                                    <div className="ca-seat__meta" style={{
                                                        fontSize: sp(11, 8), fontWeight: 900, fontFamily: 'monospace',
                                                        color: seatAwayExpired ? '#EF4444' : '#F2F7FF',
                                                        letterSpacing: 0.3, lineHeight: 1.2
                                                    }}>
                                                        {seatAwayExpired ? 'PICK UP 0:00' : `${seatAwayTimer.shortLabel} ${formatTime(seatAwayRem)}`}
                                                    </div>
                                                )}
                                                {isOccupied && seat.player?.current_chips != null && (
                                                    <div className="ca-seat__meta" style={{
                                                        fontSize: sp(14, 8), fontWeight: 700, color: '#F2F7FF',
                                                        fontFamily: 'monospace', lineHeight: 1.3
                                                    }}>
                                                        {Number(seat.player.current_chips).toLocaleString()} Chips
                                                    </div>
                                                )}
                                                {timerText && (
                                                    <div className="ca-seat__meta tt-cash-time" data-urgent={timerUrgent} style={{
                                                        fontSize: sp(14, 8), fontWeight: 700, color: timerColor,
                                                        fontFamily: 'monospace', lineHeight: 1.3
                                                    }}>
                                                        {timerText}
                                                    </div>
                                                )}
                                                {isOccupied && seat.player?.membership_required === true && seat.player?.membership_tier && (
                                                    <div className="ca-seat__meta" style={{ fontSize: sp(11, 8), color: '#F2F7FF', fontWeight: 600 }}>
                                                        {seat.player.membership_tier}
                                                    </div>
                                                )}
                                                {isOccupied && seat.player?.membership_required === true && seat.player?.membership_valid === false && (
                                                    <div className="tt-membership-alert">Membership Check Required</div>
                                                )}
                                                {!isOccupied && !incomingHold && canUseDealerTools && <div className="ca-seat__meta tt-open-hint">{isTournamentTable ? 'Sold At The Cage' : 'Tap To Seat'}</div>}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                    </div>
                </div>
                )}

                </div>
                </main>
                {!isTournamentTable && venueId && tableNum && (data?.access === 'device' || data?.access === 'staff') && (
                    <SeatedPlayerFreerollMeter
                        venueId={venueId}
                        tableNumber={tableNum}
                        fetchFn={buildGuardedFetch()}
                        preview={preview}
                        isTournamentTable={isTournamentTable}
                    />
                )}
                {/* ── Promotion / Announcement Ticker (CSS Marquee) ─────── */}
                <div style={{
                    flexShrink: 0, height: 'clamp(28px, 5vh, 44px)', display: 'flex', alignItems: 'center',
                    background: 'rgba(10,24,41,0.95)', borderTop: '1px solid rgba(68,94,119,0.5)',
                    overflow: 'hidden', whiteSpace: 'nowrap', zIndex: 15
                }}>
                    <div style={{
                        display: 'inline-flex', flexShrink: 0, willChange: 'transform',
                        animation: 'ticker-marquee 40s linear infinite',
                        animationPlayState: powerProfile.pauseAnimations ? 'paused' : 'running',
                    }}>
                        {marqueeTrack.map((item, i) => (
                            <span key={i} style={{
                                display: 'inline-block', padding: '0 40px',
                                fontSize: 16, fontWeight: 600, color: '#F2F7FF', letterSpacing: 0.3
                            }}>
                                {item}
                            </span>
                        ))}
                    </div>
                </div>

                {/* ── Toast / Error Overlays ───────────────────────── */}
                {toastMsg && (
                    <div style={{
                        position: 'absolute', top: toolsBarH + 64, left: '50%', transform: 'translateX(-50%)',
                        padding: '10px 20px', borderRadius: 12, zIndex: 30,
                        background: toastMsg.type === 'success' ? '#1054AE' : '#DC2626',
                        color: '#fff', fontSize: 14, fontWeight: 700, boxShadow: '0 8px 24px rgba(0,0,0,0.5)'
                    }}>
                        {toastMsg.text}
                    </div>
                )}

                {error && (
                    <div style={{
                        position: 'absolute', bottom: 56, left: '50%', transform: 'translateX(-50%)',
                        padding: '8px 20px', borderRadius: 12,
                        background: 'rgba(239,68,68,0.18)', border: '1px solid rgba(239,68,68,0.45)',
                        color: '#EF4444', fontSize: 13, fontWeight: 600, zIndex: 20
                    }}>
                        {error}
                    </div>
                )}

                {/* ── Incoming QR Table Concierge Drawer ──────────────────── */}
                {conciergeOpen && (
                    <SatinDialog
                        id="tablet-qr-concierge"
                        open={conciergeOpen}
                        onDismiss={() => setConciergeOpen(false)}
                        label="QR Table Concierge"
                        className="z-[43] bg-black/80 p-5"
                        sheetClassName="w-full max-w-[580px] !p-0 max-h-[88vh] overflow-y-auto"
                    >
                        <TableConciergeQueuePanel
                            venueId={venueId}
                            tableNumber={tableNum}
                            compact={true}
                            title="QR Table Concierge"
                            onClose={() => setConciergeOpen(false)}
                            onNotify={setToastMsg}
                            onCountChange={setConciergeCount}
                        />
                    </SatinDialog>
                )}

                {/* Persistent Offline-Queue Strip On Main Table Felt */}
                {offlineScanCount > 0 && !seatScanOpen && (
                    <div
                        data-testid="tablet-offline-queue-felt-banner"
                        role="status"
                        style={{
                            position: 'fixed', top: headerOffset + 8, left: '50%', transform: 'translateX(-50%)',
                            zIndex: 45, background: '#0A1829', border: '1px solid #1054AE', borderRadius: 999,
                            padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 10,
                            boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
                        }}
                    >
                        <WifiOff style={{ width: 14, height: 14, color: '#FCA5A5' }} />
                        <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>
                            {offlineScanCount} Offline Scan{offlineScanCount === 1 ? '' : 's'} Pending
                        </span>
                        <SatinButton
                            variant="primary"
                            size="sm"
                            onClick={() => { setSeatScanIntent('auto'); setSeatScanOpen(true); }}
                            style={{ fontSize: 11, padding: '4px 10px' }}
                        >
                            Tap To Replay
                        </SatinButton>
                    </div>
                )}

                {offlineScanCount > 0 && venueId && (
                    <div className="fixed bottom-3 left-3 right-3 z-40 max-w-md mx-auto">
                        <PendingSyncBanner
                            venueId={venueId}
                            fetchImpl={buildGuardedFetch()}
                            onSynced={() => {
                                setOfflineScanCount(readPendingOfflineScanCount(venueId));
                                fetchData();
                            }}
                            onNotify={(n) => setToastMsg(n)}
                        />
                    </div>
                )}

                {/* ── Unified Camera QR / Wedge / NFC / Rapid-Seat "Sit Player" Modal (Lazy-Loaded) ── */}
                {seatScanOpen && (
                    <TabletSeatScanModal
                        open={seatScanOpen}
                        tableNumber={tableNum}
                        venueId={venueId}
                        mode={isTournamentTable ? 'tournament' : 'cash'}
                        scanIntent={seatScanIntent}
                        tournamentName={tournamentName}
                        initialSeat={seatScanTarget}
                        initialCode={seatScanInitialCode}
                        openSeats={seatArr.filter((s) => s && !s.player).map((s) => s.number)}
                        fetchFn={buildGuardedFetch()}
                        onSeated={(d) => {
                            fetchData();
                            setToastMsg({
                                type: 'success',
                                text: (d?.is_dealer || d?.dealer_name)
                                    ? `Dealer Push-In: ${d.dealer_name || 'Dealer'}`
                                    : `Seated ${d?.player_name || 'Player'}${d?.seat_number ? ` At Seat ${d.seat_number}` : ''}`,
                            });
                        }}
                        onRequestPair={() => {
                            setPinValue('');
                            setPinError('');
                            setPinPurpose('pair');
                            setPinOpen(true);
                        }}
                        onClose={() => {
                            setSeatScanOpen(false);
                            setSeatScanTarget(null);
                            setSeatScanInitialCode('');
                            setSeatScanIntent('auto');
                            setOfflineScanCount(readPendingOfflineScanCount(venueId));
                        }}
                    />
                )}

                {/* ── Lazy Batch "Verify Table Roster" Modal ─────────────── */}
                {batchVerifyOpen && isTournamentTable && !preview && (
                    <TabletBatchVerifyModal
                        open={batchVerifyOpen}
                        onClose={() => setBatchVerifyOpen(false)}
                        tournamentId={tournamentId}
                        tournamentName={tournamentName}
                        tableNumber={tableNum}
                        venueId={venueId}
                        players={players}
                        fetchFn={buildGuardedFetch()}
                        preview={preview}
                        onVerified={(summary) => {
                            setToastMsg({
                                type: 'success',
                                text: `Verified ${summary?.verified_count ?? 0} Present${summary?.absent_count ? ` · ${summary.absent_count} Absent` : ''}`,
                            });
                            broadcastChange('tournaments');
                            broadcastChange('tables');
                            fetchData();
                        }}
                        onQueuedOffline={() => {
                            refreshOfflineQueueState();
                            setToastMsg({ type: 'success', text: 'Offline - Roster Verification Queued For Sync' });
                        }}
                    />
                )}

                {/* ── Lazy Staff-PIN Table Audit Drawer ──────────────────── */}
                {auditDrawerOpen && !preview && (
                    <TabletAuditDrawer
                        open={auditDrawerOpen}
                        staffSession={auditStaffSession}
                        onClose={() => {
                            setAuditDrawerOpen(false);
                            setAuditStaffSession(null);
                        }}
                        tableNumber={tableNum}
                        venueId={venueId}
                        onRequirePin={() => {
                            setAuditDrawerOpen(false);
                            setAuditStaffSession(null);
                            setPinValue('');
                            setPinError('');
                            setPinPurpose('audit');
                            setPinOpen(true);
                        }}
                    />
                )}

                {/* ── Lazy Wave 4 Kiosk Guard (Idle Auto-Update, Burn-In Dim, Remote Revoke Recovery) ── */}
                {!preview && (
                    <TabletStatusStrip
                        mode="overlays"
                        tableNum={tableNum}
                        venueName={venueName}
                        nowMs={now}
                        nextTournament={data?.next_tournament || null}
                        preview={preview}
                        tableStatus={table?.status || ''}
                        playerCount={occupiedCount}
                        idleDimMinutes={Number(data?.tablet_ops?.idle_tablet_dim_minutes) || 15}
                        powerModeCommand={powerModeCommand}
                        remoteRevoked={remoteRevoked}
                        revokedAlreadyOpen={Boolean(revokedState.revoked)}
                        onBootVersion={setBootVersion}
                        onOpenManagerPin={() => {
                            setPinValue('');
                            setPinError('');
                            setPinPurpose('pair');
                            setPinOpen(true);
                        }}
                        onRePairTablet={() => {
                            clearDeviceCredential(venueId, tableNumber);
                            setRemoteRevoked(null);
                            router.push('/commander/table-tablets').catch(() => {});
                        }}
                    />
                )}

                {/* ── Lazy Wave 3 Status Modals (Ping Identify + Revoked Recovery) ── */}
                {!preview && (pingActive || revokedState.revoked) && (
                    <TabletWave3Overlays
                        mode="modals"
                        tableNum={tableNum}
                        preview={preview}
                        pingActive={pingActive}
                        onDismissPing={dismissPing}
                        revokedState={revokedState}
                        onRePairTablet={() => {
                            clearDeviceCredential(venueId, tableNumber);
                            clearRevokedState();
                            router.push('/commander/table-tablets').catch(() => {});
                        }}
                        onOpenPairPin={() => {
                            setPinValue('');
                            setPinError('');
                            setPinPurpose('pair');
                            setPinOpen(true);
                        }}
                    />
                )}

                {/* ── Lazy Interactive Modals (Seat Timer, Service Request, PIN Switch) ── */}
                {(activeSeatModal || serviceOpen || pinOpen) && (
                    <TabletActionModals
                        tableNum={tableNum}
                        maxSeats={maxSeats}
                        data={data}
                        preview={preview}
                        now={now}
                        formatTime={formatTime}
                        seatTimerPresets={SEAT_TIMER_PRESETS}
                        seatTimers={seatTimers}
                        activeSeatModal={activeSeatModal}
                        setActiveSeatModal={setActiveSeatModal}
                        startSeatTimer={startSeatTimer}
                        clearSeatTimer={clearSeatTimer}
                        callFloorToPickUp={callFloorToPickUp}
                        pickupCallSeat={pickupCallSeat}
                        printingSlip={printingSlip}
                        handlePrintSeatSlip={handlePrintSeatSlip}
                        verifyTournamentPlayer={verifyTournamentPlayer}
                        verifyingEntryId={verifyingEntryId}
                        serviceOpen={serviceOpen}
                        setServiceOpen={setServiceOpen}
                        serviceType={serviceType}
                        setServiceType={setServiceType}
                        serviceSeat={serviceSeat}
                        setServiceSeat={setServiceSeat}
                        serviceNotes={serviceNotes}
                        setServiceNotes={setServiceNotes}
                        serviceBusy={serviceBusy}
                        submitServiceRequest={submitServiceRequest}
                        pinOpen={pinOpen}
                        setPinOpen={setPinOpen}
                        pinPurpose={pinPurpose}
                        pinValue={pinValue}
                        setPinValue={setPinValue}
                        pinError={pinError}
                        setPinError={setPinError}
                        pinBusy={pinBusy}
                        verifyPinAndSwitch={verifyPinAndSwitch}
                    />

                )}
            </div>

            {!preview && powerProfile.dimOpacity > 0 && (
                <div
                    aria-hidden="true"
                    data-testid="tablet-power-eco-overlay"
                    data-power-mode={powerProfile.mode}
                    style={{
                        position: 'fixed',
                        top: 0,
                        right: 0,
                        bottom: 0,
                        left: 0,
                        background: '#040D18',
                        opacity: powerProfile.dimOpacity,
                        pointerEvents: 'none',
                        transition: 'opacity 0.6s ease',
                        zIndex: 49,
                    }}
                />
            )}

            {venueId && (
                <GlobalFloorCallOverlay
                    venueId={venueId}
                    fetcher={buildGuardedFetch()}
                    isPreview={preview}
                />
            )}

            <InlineStyle css={`
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap');
        * { box-sizing: border-box; margin: 0; padding: 0; }
        html, body { overflow: hidden; background: #040D18; }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes pulse-border {
          0%, 100% { border-color: rgba(239,68,68,0.5); box-shadow: 0 0 0 0 rgba(239,68,68,0); }
          50% { border-color: rgba(239,68,68,0.9); box-shadow: 0 0 16px 0 rgba(239,68,68,0.2); }
        }
        @keyframes ping-flash {
          0%, 100% { border-color: #1054AE; box-shadow: 0 0 0 0 rgba(16,84,174,0.35); }
          50% { border-color: #1054AE; box-shadow: 0 0 42px 8px rgba(16,84,174,0.75); }
        }
        @keyframes ticker-marquee { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        .tt-tool-btn { padding: 8px 12px; border-radius: 10px; border: 1px solid #445E77; color: #F2F7FF; font-size: 12px; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 6px; }
        .tt-tool-btn--pri { border-color: #1054AE; }
        .tt-tool-badge { padding: 1px 6px; border-radius: 999px; background: #1054AE; color: #FFF; font-size: 11px; font-weight: 900; }
        ::-webkit-scrollbar { display: none; }
      `} />
        </>
    );
}

const fullScreenStyle = {
    position: 'fixed', top: 0, right: 0, bottom: 0, left: 0,
    display: 'flex', flexDirection: 'column',
    background: '#040D18', color: '#F2F7FF',
    fontFamily: 'Inter, sans-serif',
    overflow: 'hidden',
    overscrollBehavior: 'none',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    touchAction: 'manipulation',
};
