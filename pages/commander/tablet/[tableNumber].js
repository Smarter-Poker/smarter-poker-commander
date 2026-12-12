/**
 * Tablet Display - Fullscreen Read-Only Kiosk View for a Single Table
 * /commander/tablet/[tableNumber]?venue=VENUE_ID
 *
 * Each physical tablet opens this URL locked to one table.
 * No auth required - the URL IS the assignment.
 *
 * Features:
 * - Fullscreen poker table with seat badges, live drift-free timers, Paused / Meal Break / Missed Blinds badges
 * - Live High Hand pill & Waitlist count badge in felt center
 * - Player Food / Drink / Chip Runner service request drawer (POST /api/commander/services/request)
 * - PIN-protected switch to Dealer Mode (/commander/dealer/[tableNumber])
 * - Real-time via Supabase Realtime (sessions, rotations, games, entries, tournaments, announcements, promotions, high_hands) + 10s fallback polling
 * - Promotion & room announcement marquee ticker (heartbeat handled automatically by tablet-data.js)
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { createClient } from '@supabase/supabase-js';
import { Lock, Trophy, Users, UtensilsCrossed, Coffee, Coins, X, CheckCircle2, Loader2, Delete, Printer, Timer, Bell, AlertTriangle, Hand, QrCode, Radio, ShieldOff, Wifi, WifiOff, MessageSquare } from 'lucide-react';
import { busEmit } from '../../../src/engine/EventBus';
import { getVenueId, getStaffSession, getToken } from '../../../src/lib/commander/clientAuth';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import useClientNow from '../../../src/hooks/useClientNow';
import ClubArenaTableFelt, { clubArenaRoomStyle, clubArenaDealerPuckStyle, seatScale, seatClass, SEAT_BOX_CLASS, SEAT_BOX_STYLE } from '../../../src/components/commander/shared/ClubArenaTable';
import { apiData, asArray, apiError } from '../../../src/lib/commander/apiShape';
import { floorOperationKey, finishFloorOperation } from '../../../src/lib/commander/floorOperationKey';
import { flushOfflineQueue } from '../../../src/lib/commander/offlineQueue';
import { resilientWrite } from '../../../src/lib/commander/resilientWrite';
import useAppHeaderOffset from '../../../src/hooks/useAppHeaderOffset';
import useEscapeToClose from '../../../src/hooks/useEscapeToClose';
import { clearDeviceCredential, deviceCredentialFetch, getDeviceCredential, pairDevice } from '../../../src/lib/commander/deviceCredentialClient';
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

const TableConciergeQueuePanel = dynamic(
    () => import('../../../src/components/commander/floor/TableConciergeQueuePanel'),
    { ssr: false }
);
const TabletFloorToolsBar = dynamic(
    () => import('../../../src/components/commander/tablet/TabletFloorToolsBar'),
    { ssr: false }
);

const sp = seatScale(1100);

const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
const supabaseAnonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
const supabase = (typeof window !== 'undefined' && supabaseUrl && supabaseAnonKey)
    ? createClient(supabaseUrl, supabaseAnonKey)
    : null;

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
    if (status === 'paused' || status === 'meal_break') return '#22D3EE';
    if (seconds <= 0) return '#EF4444';
    if (seconds <= 300) return '#EF4444';
    if (seconds <= 900) return '#22D3EE';
    return '#5AA9FF';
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

function computeSeatPositions(maxSeats) {
    const rx = 47, ry = 22, cxE = 50, cyE = 50;
    const STEPS = 360;
    const startAngle = Math.PI / 2;
    const cumArc = [0];
    for (let i = 1; i <= STEPS; i++) {
        const t0 = startAngle + ((i - 1) / STEPS) * 2 * Math.PI;
        const t1 = startAngle + (i / STEPS) * 2 * Math.PI;
        const dx = rx * (Math.cos(t1) - Math.cos(t0));
        const dy = ry * (Math.sin(t1) - Math.sin(t0));
        cumArc.push(cumArc[i - 1] + Math.sqrt(dx * dx + dy * dy));
    }
    const totalArc = cumArc[STEPS];
    const totalSlots = maxSeats + 1;
    const allPos = [];
    for (let p = 0; p < totalSlots; p++) {
        const target = (p / totalSlots) * totalArc;
        let idx = 1;
        while (idx <= STEPS && cumArc[idx] < target) idx++;
        const angle = startAngle + (idx / STEPS) * 2 * Math.PI;
        allPos.push({
            top: `${cyE + ry * Math.sin(angle)}%`,
            left: `${cxE + rx * Math.cos(angle)}%`
        });
    }
    const dealerPos = allPos[0];
    const seatPositions = allPos.slice(1);
    seatPositions.forEach(p => { const t = parseFloat(p.top); if (t < 30) p.top = '30%'; });
    return { dealerPos, seatPositions };
}

export default function TabletDisplay() {
    // Start below the app header so its artwork never covers the tablet's controls.
    const headerOffset = useAppHeaderOffset();
    const screenStyle = { ...fullScreenStyle, top: headerOffset };
    useEffect(() => { busEmit.sessionStart('commander-tablet-tableNumber'); }, []);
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
    const lastFetchAt = useRef(0);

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

    // PIN-Protected Dealer Mode Switch
    const [pinOpen, setPinOpen] = useState(false);
    // 'dealer' switches to Dealer Mode after the PIN; 'pair' only pairs this tablet.
    const [pinPurpose, setPinPurpose] = useState('dealer');
    const [pinValue, setPinValue] = useState('');
    const [pinError, setPinError] = useState('');
    const [pinBusy, setPinBusy] = useState(false);

    // Away / TMW (15m), Meal Lock (45m / 60m) Seat Timers & Table House Rules
    const [seatTimers, setSeatTimers] = useState({});
    const [activeSeatModal, setActiveSeatModal] = useState(null);
    const [activeDirectives, setActiveDirectives] = useState([]);
    const [ackedDirectiveIds, setAckedDirectiveIds] = useState({});
    const [ackingDirectiveId, setAckingDirectiveId] = useState(null);
    const [houseRules, setHouseRules] = useState({});
    const [houseRuleSaving, setHouseRuleSaving] = useState('');
    const pickupSubmitting = useRef(false);
    const [pickupCallSeat, setPickupCallSeat] = useState(null);
    const [printingSlip, setPrintingSlip] = useState(false);

    const [fallbackVenueId] = useState(() => getVenueId());
    const venueId = venue || data?.table?.venue_id || fallbackVenueId || '';
    const venueIdRef = useRef(venueId);
    useEffect(() => { venueIdRef.current = venueId; }, [venueId]);

    // Wave 3: Shared tablet battery telemetry, ping alert, revocation guard, wake lock & online strip
    const { batteryPct, isCharging } = useTabletBatteryTelemetry();
    const batteryRef = useRef({ batteryPct: null, isCharging: null });
    batteryRef.current = { batteryPct, isCharging };

    const {
        revokedState,
        inspectResponse: inspectRevocation,
        clearRevokedState,
    } = useTabletRevocationGuard({ tableNumber, venueId });
    const inspectRevocationRef = useRef(inspectRevocation);
    inspectRevocationRef.current = inspectRevocation;

    const { pingActive, dismissPing } = useTabletPingAlert(preview ? null : data?.ping_requested_at);
    useScreenWakeLock(!preview);
    const { isOnline, justReconnected } = useTabletOnlineStatus();

    // Escape closes the topmost tablet dialog (QA wave 2 A18).
    useEscapeToClose([
        [pinOpen, () => setPinOpen(false)],
        [pingActive, dismissPing],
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
        try {
            const vidParam = venue || fallbackVenueId || '';
            const baseUrl = `/api/commander/dealer/tablet-data?table=${tableNumber}${vidParam ? `&venue_id=${encodeURIComponent(vidParam)}` : ''}${preview ? '&preview=1' : ''}`;
            const fetchOpts = signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {};
            // A paired tablet proves its room and table with its device
            // credential and reports battery telemetry; preview mode skips both.
            const credentialVenue = vidParam || venueIdRef.current || '';
            let res;
            if (preview) {
                res = await fetch(baseUrl, { ...fetchOpts, headers: buildTabletAuthHeaders() });
            } else {
                const url = appendBatteryQueryParams(baseUrl, batteryRef.current);
                const batteryHeaders = buildBatteryHeaders(batteryRef.current);
                const guardedFetch = createGuardedTabletFetch({
                    venueId: credentialVenue,
                    tableNumber,
                    onRevoked: (status, json, sentToken) => {
                        inspectRevocationRef.current(status, json, sentToken);
                    },
                });
                res = await guardedFetch(url, { ...fetchOpts, headers: batteryHeaders });
            }
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json.success) {
                if (!preview && (res.status === 401 || res.status === 403)) {
                    const handled = inspectRevocationRef.current(res.status, json, null);
                    if (handled) {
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
            clearRevokedState();
            setData(d);
            if (d.venue_name) setVenueName(d.venue_name);
            setPromotions(asArray(d.promotions));
            setAnnouncements(asArray(d.announcements));
            setHighHand(d.high_hand || null);
            setWaitlistCount(Number(d.waitlist_count) || 0);
            setActiveDirectives(asArray(d.active_directives));
            lastFetchAt.current = Date.now();
            setError(null);
            setLoadError(null);
        } catch (err) {
            if (err?.name !== 'AbortError') {
                console.warn('[tablet/[tableNumber]] fetch error:', err);
                setError('Connection Lost - Retrying...');
                setLoadError('Could Not Load Table Display');
            }
        } finally {
            setLoading(false);
        }
    }, [router.isReady, tableNumber, venue, fallbackVenueId, preview, clearRevokedState]);

    useCommanderSync(
        venueId,
        () => {
            fetchData();
            reloadLocalSeatTimers();
            reloadLocalHouseRules();
        },
        { entities: ['tables', 'games', 'dealers', 'floor_calls'] }
    );

    useEffect(() => {
        if (!router.isReady || !tableNumber) return;
        const ctrl = new AbortController();
        const reconnect = () => {
            fetchData(ctrl.signal);
            if (!preview) flushOfflineQueue().catch(e => console.warn('[tablet] queued requests unavailable', e?.message));
        };
        if (navigator.onLine && !preview) reconnect();
        else fetchData(ctrl.signal);
        window.addEventListener('online', reconnect);
        const poll = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            fetchData(ctrl.signal);
        }, POLL_INTERVAL);
        return () => {
            ctrl.abort();
            clearInterval(poll);
            window.removeEventListener('online', reconnect);
        };
    }, [router.isReady, tableNumber, fetchData, preview]);

    // Pair this tablet silently when the browser already holds a staff session
    // for this room (opened from Table Tablets, or a signed-in floor device).
    useEffect(() => {
        if (preview || !router.isReady || !tableNumber || !venueId) return undefined;
        if (getDeviceCredential(venueId, tableNumber)) return undefined;
        const staffSess = getStaffSession();
        if (!staffSess) return undefined;
        let cancelled = false;
        pairDevice({ venueId, tableNumber: Number(tableNumber), staffSession: staffSess, bearer: getToken() })
            .then((ok) => { if (ok && !cancelled) fetchData(); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [router.isReady, tableNumber, venueId, fetchData, preview]);

    // 1-second local clock for drift-free countdowns
    useEffect(() => {
        const tick = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return;
            setNow(Date.now());
        }, 1000);
        return () => clearInterval(tick);
    }, [setNow]);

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
                ? createGuardedTabletFetch({
                    venueId,
                    tableNumber,
                    onRevoked: (status, json, sentToken) => inspectRevocationRef.current(status, json, sentToken),
                })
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
    }, [preview, ackingDirectiveId, tableNumber, venueId]);

    /* ─── Supabase Realtime (includes tournaments, announcements, promotions, high_hands) ─── */
    useEffect(() => {
        if (!supabase || !router.isReady || !tableNumber || !venueId) return;
        let reconnects = 0;
        const MAX_RECONNECT = 3;
        let currentChannel = null;
        let reconnectTimer = null;

        function connectChannel() {
            if (currentChannel) {
                try { supabase.removeChannel(currentChannel); } catch { /* ignore */ }
            }
            const channel = supabase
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

        connectChannel();
        return () => {
            if (reconnectTimer) clearTimeout(reconnectTimer);
            if (currentChannel) {
                try { supabase.removeChannel(currentChannel); } catch { /* ignore */ }
            }
        };
    }, [router.isReady, tableNumber, venueId, fetchData]);

    /* ─── Tournament Clock (with AbortController cleanup) ──────── */
    const tournamentId = data?.table?.tournament_id || null;
    const isTournamentTable = data?.table?.mode === 'tournament' && !!tournamentId;

    const fetchClock = useCallback(async (signal) => {
        if (!tournamentId) return;
        try {
            const fetchOpts = signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {};
            const res = await fetch(`/api/commander/tournaments/${tournamentId}/clock`, fetchOpts);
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
    }, [tournamentId]);

    const fetchHandForHand = useCallback(async (signal) => {
        if (!tournamentId) return;
        try {
            const headers = buildTabletAuthHeaders();
            const fetchOpts = {
                headers,
                ...(signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {})
            };
            const res = await fetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, fetchOpts);
            if (!res.ok) return;
            const json = await res.json().catch(() => ({}));
            if (json?.success) setH4hState(apiData(json));
        } catch (err) {
            if (err?.name !== 'AbortError') console.warn('Tablet H4H fetch error:', err);
        }
    }, [tournamentId]);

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
            const res = await fetch(`/api/commander/tournaments/${tournamentId}/hand-for-hand`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ action: nextAction, table_number: parsedTableNum })
            });
            const json = await res.json().catch(() => ({}));
            if (res.status === 401 || res.status === 403) {
                setToastMsg({ type: 'error', text: 'Enter Staff PIN To Update Hand-For-Hand' });
                setPinValue('');
                setPinError('');
                setPinPurpose('dealer');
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
                    fetchImpl: deviceCredentialFetch(venueId, tableNumber),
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
        if (!pinValue || pinValue.length !== 4) {
            setPinError('Enter 4-Digit Staff PIN');
            return;
        }
        setPinBusy(true);
        setPinError('');
        try {
            const res = await fetch('/api/commander/staff/verify-pin', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin_code: pinValue, venue_id: venueId || undefined })
            });
            const json = await res.json().catch(() => ({}));
            if (res.ok && json.success && apiData(json).staff) {
                // Any staff PIN entered on this tablet pairs it with its table.
                const paired = await pairDevice({ venueId, tableNumber: Number(tableNumber), staffSession: apiData(json).staff });
                if (paired) clearRevokedState();
                setPinOpen(false);
                setPinValue('');
                if (pinPurpose === 'pair') {
                    setToastMsg(paired
                        ? { type: 'success', text: 'Tablet Paired With This Table' }
                        : { type: 'error', text: 'Could Not Pair This Tablet - Try Again' });
                    fetchData();
                    return;
                }
                router.push(`/commander/dealer/${tableNumber}`);
            } else {
                setPinError(extractErr(json, 'Invalid Staff PIN'));
            }
        } catch {
            setPinError('Network Error - Try Again');
        } finally {
            setPinBusy(false);
        }
    };

    const startSeatTimer = (seatNum, preset, playerName) => {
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
            playerName: playerName || `Seat ${seatNum}`,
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

    const callFloorToPickUp = async (seatNum, timerInfo) => {
        if (!venueId || !tableNumber) {
            setToastMsg({ type: 'error', text: 'Venue Not Ready Yet' });
            return;
        }
        if (pickupSubmitting.current || preview) return;
        pickupSubmitting.current = true;
        const action = `tablet-${tableNumber}-pickup-${seatNum}`;
        setPickupCallSeat(seatNum);
        try {
            const res = await deviceCredentialFetch(venueId, tableNumber)('/api/commander/services/request', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': floorOperationKey(venueId, action, [seatNum, timerInfo?.expiresAt]) },
                body: JSON.stringify({
                    venue_id: venueId,
                    table_number: parseInt(tableNumber, 10),
                    seat_number: parseInt(seatNum, 10),
                    request_type: 'floor',
                    source: 'table_tablet',
                    details: {
                        notes: `Seat ${seatNum} (${timerInfo?.playerName || 'Player'}) ${timerInfo?.label || 'Away / TMW'} Expired 0:00 - Call Floor To Pick Up Chips`,
                    },
                }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json.success) {
                setToastMsg({ type: 'error', text: extractErr(json, 'Floor Pick Up Call Failed') });
                return;
            }
            broadcastChange('floor_calls');
            broadcastChange('tables');
            setToastMsg({ type: 'success', text: `Floor Called To Pick Up Seat ${seatNum}` });
        } catch {
            setToastMsg({ type: 'error', text: 'Connection Error - Try Again' });
        } finally {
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
            const res = await fetch('/api/commander/tables/house-rules', {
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
                setToastMsg({ type: 'error', text: 'Enter Staff PIN To Update Table House Rules' });
                setPinValue('');
                setPinError('');
                setPinPurpose('dealer');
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
            const targetPlayer = seatObj?.player || null;
            const lines = [
                { label: 'Table', value: `Table ${tableNum}` },
                { label: 'Game', value: `${gameType}${stakes ? ` ${stakes}` : ''}` },
            ];
            if (seatObj) {
                lines.push({ label: 'Seat', value: `Seat ${seatObj.number}` });
                lines.push({ label: 'Player', value: targetPlayer?.player_name || 'Open Seat' });
                const timerEntry = seatTimers[String(seatObj.number)];
                if (timerEntry) {
                    lines.push({ label: 'Timer', value: timerEntry.label });
                }
            } else {
                lines.push({ label: 'Occupied', value: `${occupiedCount} / ${maxSeats}` });
                lines.push({ label: 'Dealer', value: dealer?.name || 'Unassigned' });
                seatArr.filter((s) => s.player).forEach((s) => {
                    lines.push({ label: `Seat ${s.number}`, value: s.player.player_name });
                });
            }
            if (activeRulesList.length > 0) {
                lines.push({ label: 'House Rules', value: activeRulesList.join(', ') });
            }
            lines.push({ label: 'Printed', value: new Date().toLocaleString() });

            const receiptConfig = {
                venueName: venueName || 'Club Commander',
                title: seatObj ? 'TABLE SEAT SLIP' : 'TABLE ROSTER SLIP',
                lines,
                footer: ['Club Commander Table Display'],
            };

            const { buildEscPosReceipt, printEscPosReceipt, connectThermalPrinter, isThermalPrinterConnected } = await import('../../../src/lib/commander/escposPrinter');
            const bytes = buildEscPosReceipt(receiptConfig);
            if (!isThermalPrinterConnected()) {
                await connectThermalPrinter();
            }
            const printRes = await printEscPosReceipt(bytes);
            if (printRes.printed) {
                setToastMsg({ type: 'success', text: seatObj ? `Seat ${seatObj.number} Slip Printed` : `Table ${tableNum} Seat Slip Printed` });
            } else {
                const { openPrintReport } = await import('../../../src/lib/commander/reportExport');
                const rowsHtml = lines
                    .map((l) => `<tr><td style="padding:4px 8px;color:#555;">${l.label}</td><td style="padding:4px 8px;font-weight:700;text-align:right;">${l.value}</td></tr>`)
                    .join('');
                openPrintReport({
                    title: `${receiptConfig.venueName} - ${receiptConfig.title}`,
                    html: `<div style="max-width:340px;margin:0 auto;font-family:monospace;"><h2 style="text-align:center;margin:0 0 8px;">${receiptConfig.venueName}</h2><p style="text-align:center;font-weight:700;margin:0 0 12px;">${receiptConfig.title}</p><table style="width:100%;border-collapse:collapse;font-size:13px;">${rowsHtml}</table></div>`,
                });
                setToastMsg({ type: 'success', text: 'Seat Slip Print Preview Opened' });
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
    const players = asArray(data?.players);
    const dealer = data?.dealer;
    const maxSeats = table?.max_seats || 9;
    const { dealerPos, seatPositions } = computeSeatPositions(maxSeats);
    const gameType = (table?.game_type || 'NLH').toUpperCase();
    const stakes = table?.stakes || '';
    const tableNum = parseInt(tableNumber, 10) || 0;
    const isActive = table?.status === 'in_use';

    const tournamentName = clockData?.tournament?.name || '';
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

    if (loading) return (
        <div style={screenStyle}>
            <Head><title>Table {tableNumber} | Tablet</title></Head>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
                <div style={{ width: 48, height: 48, border: '4px solid #1981EC', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
                <div style={{ color: '#9FB3C8', fontSize: 16.5, fontWeight: 600 }}>Loading Table {tableNumber}...</div>
            </div>
            <InlineStyle css={`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`} />
        </div>
    );

    return (
        <>
            <Head>
                <title>Table {tableNum} | {venueName || 'Tablet'}</title>
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                <meta name="robots" content="noindex, nofollow" />
            </Head>

            <div style={screenStyle}>
                <div ref={toolsBarRef} style={{ position: 'relative', zIndex: 30 }}>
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
                                background: !isOnline ? 'rgba(239,68,68,0.22)' : 'rgba(90,169,255,0.2)',
                                borderBottom: `2px solid ${!isOnline ? '#EF4444' : '#5AA9FF'}`,
                                color: !isOnline ? '#FCA5A5' : '#86DAFF',
                            }}
                        >
                            {!isOnline ? <WifiOff size={15} aria-hidden="true" /> : <Wifi size={15} aria-hidden="true" />}
                            <span>{!isOnline ? 'Offline - Queued Actions Will Sync' : 'Reconnected - Syncing Table'}</span>
                        </div>
                    )}
                    {visibleDirectives.length > 0 && (
                        <div
                            role="region"
                            aria-label="Floor Directives"
                            data-testid="tablet-directive-banner"
                            style={{
                                padding: '10px 16px',
                                background: 'rgba(10,24,41,0.98)',
                                borderBottom: '2px solid #22D3EE',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 8,
                            }}
                        >
                            {visibleDirectives.map((dir) => {
                                const isUrgent = dir.priority === 'urgent';
                                const sentTime = dir.created_at
                                    ? new Date(dir.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
                                    : '';
                                return (
                                    <div
                                        key={dir.id}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: 12,
                                            flexWrap: 'wrap',
                                            padding: '10px 14px',
                                            borderRadius: 12,
                                            background: isUrgent ? 'rgba(239,68,68,0.18)' : 'rgba(34,211,238,0.14)',
                                            border: `2px solid ${isUrgent ? '#EF4444' : '#22D3EE'}`,
                                        }}
                                    >
                                        <div style={{ minWidth: 0, flex: 1 }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
                                                <MessageSquare size={15} color={isUrgent ? '#FCA5A5' : '#22D3EE'} aria-hidden="true" />
                                                <span style={{ fontSize: 11, fontWeight: 900, textTransform: 'uppercase', letterSpacing: 1, color: isUrgent ? '#FCA5A5' : '#22D3EE' }}>
                                                    {isUrgent ? 'Urgent Floor Directive' : 'Floor Directive'}
                                                </span>
                                                <span style={{ fontSize: 11, fontWeight: 600, color: '#BDD0E2' }}>
                                                    {dir.sent_by_name || 'Floor Staff'}{sentTime ? ` · ${sentTime}` : ''}
                                                </span>
                                            </div>
                                            <div style={{ fontSize: 16, fontWeight: 800, color: '#F2F7FF', lineHeight: 1.3 }}>
                                                {dir.message}
                                            </div>
                                        </div>
                                        <SatinButton
                                            variant={isUrgent ? 'danger' : 'primary'}
                                            size="md"
                                            disabled={preview || ackingDirectiveId === dir.id}
                                            onClick={() => acknowledgeDirective(dir)}
                                            style={{ minHeight: 44, minWidth: 112, flexShrink: 0 }}
                                        >
                                            <CheckCircle2 size={16} aria-hidden="true" />
                                            {ackingDirectiveId === dir.id ? 'Sending...' : 'Got It'}
                                        </SatinButton>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                    <TabletFloorToolsBar
                        venueId={venue || table?.venue_id || getVenueId()}
                        tableNumber={tableNum}
                        sessions={players}
                        onSessionUpdated={() => {
                            try { broadcastChange('sessions'); } catch { /* non-fatal */ }
                        }}
                    />
                </div>
                {/* Top-Left Compact Table House Rules Toggle Chips */}
                <div className="cmd-tablet-rule-tools" style={{ top: toolsBarH + (isTabletH4hActive ? 156 : isTournamentTable ? 68 : 12), left: 14, zIndex: 25, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {TABLE_HOUSE_RULE_CHIPS.map((rule) => {
                        const active = Boolean(houseRules[rule.key]);
                        return (
                            <button
                                key={rule.key}
                                type="button"
                                disabled={preview || Boolean(houseRuleSaving)}
                                onClick={() => toggleHouseRule(rule.key, rule.label)}
                                aria-pressed={active}
                                style={{
                                    padding: '6px 10px', borderRadius: 999,
                                    backgroundColor: active ? 'rgba(34,211,238,0.2)' : 'rgba(10,24,41,0.88)',
                                    border: `1px solid ${active ? '#22D3EE' : '#445E77'}`,
                                    color: active ? '#22D3EE' : '#BDD0E2',
                                    fontSize: 11, fontWeight: 700, cursor: 'pointer',
                                }}
                            >
                                {rule.label}
                            </button>
                        );
                    })}
                </div>

                {/* Corner Floating Controls: Print Seat Slip + QR Table Concierge + Player Service + PIN Dealer Switch */}
                <div className="cmd-tablet-action-tools" style={{ top: toolsBarH + (isTabletH4hActive ? 156 : isTournamentTable ? 68 : 12), right: 14, zIndex: 25, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button
                        type="button"
                        disabled={preview}
                        onClick={() => setConciergeOpen(true)}
                        aria-label="QR Table Concierge"
                        style={{
                            padding: '8px 12px', borderRadius: 10,
                            backgroundColor: conciergeCount > 0 ? 'rgba(12,85,192,0.88)' : 'rgba(10,24,41,0.88)',
                            border: `1px solid ${conciergeCount > 0 ? '#22D3EE' : '#445E77'}`,
                            color: '#F2F7FF', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                            display: 'flex', alignItems: 'center', gap: 6
                        }}
                    >
                        <QrCode size={14} color="#22D3EE" /> QR Table Concierge
                        {conciergeCount > 0 && (
                            <span style={{
                                padding: '1px 6px', borderRadius: 999,
                                background: '#22D3EE', color: '#040D18',
                                fontSize: 11, fontWeight: 900
                            }}>
                                {conciergeCount}
                            </span>
                        )}
                    </button>
                    <button
                        type="button"
                        disabled={printingSlip}
                        onClick={() => handlePrintSeatSlip(null)}
                        aria-label="Print Seat Slip"
                        style={{
                            padding: '8px 12px', borderRadius: 10,
                            backgroundColor: 'rgba(10,24,41,0.88)', border: '1px solid #445E77',
                            color: '#22D3EE', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                            display: 'flex', alignItems: 'center', gap: 6, opacity: printingSlip ? 0.6 : 1
                        }}
                    >
                        <Printer size={14} color="#22D3EE" /> Print Seat Slip
                    </button>
                    <button
                        type="button"
                        onClick={() => { setServiceType('food'); setServiceSeat(''); setServiceOpen(true); }}
                        style={{
                            padding: '8px 14px', borderRadius: 10,
                            backgroundColor: 'rgba(10,24,41,0.88)', border: '1px solid #445E77',
                            color: '#F2F7FF', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                            display: 'flex', alignItems: 'center', gap: 6
                        }}
                    >
                        <UtensilsCrossed size={14} color="#86DAFF" /> Service
                    </button>
                    <button
                        type="button"
                        disabled={preview}
                        onClick={() => { setPinValue(''); setPinError(''); setPinPurpose('dealer'); setPinOpen(true); }}
                        aria-label="Switch To Dealer Mode"
                        title="Switch To Dealer Mode (PIN Required)"
                        style={{
                            padding: '8px 12px', borderRadius: 10,
                            backgroundColor: 'rgba(10,24,41,0.88)', border: '1px solid #445E77',
                            color: '#BDD0E2', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                            display: 'flex', alignItems: 'center', gap: 6
                        }}
                    >
                        <Lock size={14} /> Dealer
                    </button>
                    {!preview && data?.access === 'public' && (
                        <button
                            type="button"
                            onClick={() => { setPinValue(''); setPinError(''); setPinPurpose('pair'); setPinOpen(true); }}
                            aria-label="Pair This Tablet"
                            title="This Tablet Is Not Paired - Names Are Shortened Until A Staff PIN Pairs It"
                            style={{
                                padding: '8px 12px', borderRadius: 10,
                                backgroundColor: 'rgba(10,24,41,0.88)', border: '1px solid #22D3EE',
                                color: '#22D3EE', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                                display: 'flex', alignItems: 'center', gap: 6
                            }}
                        >
                            <Lock size={14} /> Pair Tablet
                        </button>
                    )}
                </div>

                {/* ── Tournament header (tournament tables only) ─────────── */}
                {isTournamentTable && (
                    <div style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        gap: 16, padding: '10px 24px',
                        background: 'rgba(10,24,41,0.95)', borderBottom: '1px solid rgba(34,211,238,0.25)',
                        flexShrink: 0, zIndex: 10
                    }}>
                        <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 2 }}>
                                {venueName || 'Poker Room'} · Table {tableNum}
                            </div>
                            <div style={{ fontSize: 22, fontWeight: 900, color: '#22D3EE', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {tournamentName || 'Tournament'}
                            </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 24, flexShrink: 0 }}>
                            <div style={{ textAlign: 'center' }}>
                                <div style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 1.5 }}>
                                    {isBreakLevel ? 'Status' : 'Level'}
                                </div>
                                <div style={{ fontSize: 20, fontWeight: 800, color: '#F2F7FF' }}>{levelLabel}</div>
                            </div>
                            {!isBreakLevel && blindsLabel && (
                                <div style={{ textAlign: 'center' }}>
                                    <div style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 1.5 }}>Blinds</div>
                                    <div style={{ fontSize: 20, fontWeight: 800, color: '#F2F7FF' }}>{blindsLabel}</div>
                                </div>
                            )}
                            <div style={{ textAlign: 'center' }}>
                                <div style={{ fontSize: 12, fontWeight: 600, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 1.5 }}>Time Left</div>
                                <div style={{ fontSize: 22, fontWeight: 900, color: '#5AA9FF', fontFamily: 'monospace' }}>
                                    {levelRemaining === null ? '--:--' : formatTime(levelRemaining)}
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* ── Synchronized Hand-For-Hand Giant Tap Control (tournament H4H mode) ── */}
                {isTabletH4hActive && (() => {
                    const completedTables = asArray(h4hState?.completed_tables).map((t) => Number(t));
                    const isThisTableComplete = completedTables.includes(tableNum);
                    const completedCount = h4hState?.completed_count ?? completedTables.length;
                    const totalTables = h4hState?.total_tables ?? asArray(h4hState?.active_tables).length;
                    const allTablesComplete = Boolean(h4hState?.all_tables_complete);
                    const roundNumber = Math.max(1, Number(h4hState?.round_number) || 1);
                    return (
                        <div style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                            gap: 16, padding: '10px 24px',
                            background: 'rgba(10,24,41,0.96)',
                            borderBottom: '2px solid rgba(34,211,238,0.55)',
                            flexShrink: 0, zIndex: 26, flexWrap: 'wrap'
                        }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <Hand size={20} color="#22D3EE" />
                                    <span style={{ fontSize: 14, fontWeight: 800, color: '#22D3EE', textTransform: 'uppercase', letterSpacing: 1 }}>
                                        Hand-For-Hand · Round #{roundNumber}
                                    </span>
                                </div>
                                <span style={{
                                    padding: '5px 12px', borderRadius: 999,
                                    background: allTablesComplete ? 'rgba(90, 169, 255,0.2)' : '#132A42',
                                    border: `1px solid ${allTablesComplete ? '#5AA9FF' : '#445E77'}`,
                                    color: allTablesComplete ? '#5AA9FF' : '#86DAFF',
                                    fontSize: 13, fontWeight: 800
                                }}>
                                    {completedCount} Of {totalTables} Tables Complete
                                </span>
                            </div>
                            <button
                                type="button"
                                disabled={preview || h4hBusy}
                                onClick={toggleTabletHandForHand}
                                style={{
                                    minHeight: 64, minWidth: 260, padding: '12px 24px',
                                    borderRadius: 16, cursor: h4hBusy ? 'wait' : 'pointer',
                                    background: isThisTableComplete ? '#5AA9FF' : '#0C55C0',
                                    border: `2px solid ${isThisTableComplete ? '#F2F7FF' : '#86DAFF'}`,
                                    color: '#FFFFFF', fontSize: 18, fontWeight: 900,
                                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
                                    opacity: h4hBusy ? 0.65 : 1,
                                    boxShadow: '0 6px 20px rgba(0,0,0,0.4)'
                                }}
                            >
                                {h4hBusy ? (
                                    <Loader2 size={22} />
                                ) : isThisTableComplete ? (
                                    <CheckCircle2 size={22} />
                                ) : (
                                    <Hand size={22} />
                                )}
                                <div style={{ textAlign: 'left' }}>
                                    <div style={{ lineHeight: 1.1 }}>
                                        {isThisTableComplete ? 'Hand Complete' : 'Hand In Progress'}
                                    </div>
                                    <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.9 }}>
                                        {isThisTableComplete
                                            ? (allTablesComplete ? 'All Tables Complete - Wait For Floor' : 'Tap To Revert To Hand In Progress')
                                            : 'Tap When Hand Is Complete'}
                                    </div>
                                </div>
                            </button>
                        </div>
                    );
                })()}

                {/* Automatic Red Escalation Alert — Away / TMW & Meal Lock Timer Expired (0:00) */}
                {expiredSeatTimers.length > 0 && (
                    <div role="alert" style={{
                        position: 'absolute', top: toolsBarH + (isTournamentTable ? 116 : 56), left: '50%', transform: 'translateX(-50%)',
                        zIndex: 28, width: '92%', maxWidth: 680,
                        background: 'rgba(239,68,68,0.22)', border: '2px solid #EF4444', borderRadius: 14,
                        padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8,
                        backdropFilter: 'blur(8px)', boxShadow: '0 8px 28px rgba(239,68,68,0.35)'
                    }}>
                        {expiredSeatTimers.map(({ seatNum, info }) => (
                            <div key={seatNum} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 800, color: '#F2F7FF' }}>
                                    <AlertTriangle size={16} color="#EF4444" />
                                    <span>Seat {seatNum} ({info.playerName}) · {info.label} Expired 0:00</span>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <button
                                        type="button"
                                        disabled={preview || pickupCallSeat === seatNum}
                                        onClick={() => callFloorToPickUp(seatNum, info)}
                                        style={{
                                            padding: '7px 12px', borderRadius: 8, border: 'none', cursor: 'pointer',
                                            background: '#EF4444', color: '#fff', fontSize: 12, fontWeight: 800,
                                            display: 'flex', alignItems: 'center', gap: 5
                                        }}
                                    >
                                        <Bell size={13} /> Call Floor To Pick Up
                                    </button>
                                    <button
                                        type="button"
                                        disabled={preview}
                                        onClick={() => clearSeatTimer(seatNum)}
                                        style={{
                                            padding: '7px 10px', borderRadius: 8, border: '1px solid #445E77',
                                            background: '#0A1829', color: '#BDD0E2', fontSize: 12, fontWeight: 700, cursor: 'pointer'
                                        }}
                                    >
                                        Clear
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                {/* ── Table Visual (full height) ─────────── */}
                {loadError && !data ? (
                    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
                        <LoadError message={loadError} onRetry={() => { setLoading(true); fetchData(); }} />
                    </div>
                ) : (
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '8px 24px 48px', overflow: 'hidden' }}>
                    <div style={{ width: '100%', maxWidth: 1100, position: 'relative' }}>
                        <div style={clubArenaRoomStyle({ position: 'relative', width: '100%', paddingBottom: '58%', overflow: 'hidden', borderRadius: 16 })}>
                            <div className={SEAT_BOX_CLASS} style={{ ...SEAT_BOX_STYLE, position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: '1 / 1', marginTop: '-20%' }}>
                                <ClubArenaTableFelt />

                                {/* Center info + High Hand & Waitlist Pills */}
                                <div className="ca-seat-center" style={{
                                    position: 'absolute', top: '48%', left: '50%',
                                    transform: 'translate(-50%, -50%)', zIndex: 5, textAlign: 'center'
                                }}>
                                    <div style={{ fontSize: sp(14, 9), fontWeight: 600, color: 'rgba(255,255,255,0.55)', textTransform: 'uppercase', letterSpacing: 2, marginBottom: 6 }}>
                                        {venueName || 'Poker Room'} · Table {tableNum}
                                    </div>
                                    {isTournamentTable ? (
                                        <>
                                            <div style={{ fontSize: sp(30, 14), fontWeight: 900, color: '#22D3EE', letterSpacing: 0.5 }}>
                                                {tournamentName || 'Tournament'}
                                            </div>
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
                                            <div style={{ fontSize: sp(32, 14), fontWeight: 900, color: 'rgba(255,255,255,0.9)', textTransform: 'uppercase', letterSpacing: 1 }}>
                                                {gameType}
                                            </div>
                                            <div style={{ fontSize: sp(22, 11), color: 'rgba(255,255,255,0.65)', marginTop: 4, fontWeight: 700 }}>
                                                {stakes}
                                            </div>
                                            {!isActive && (
                                                <div style={{ fontSize: sp(14, 9), color: '#86DAFF', fontWeight: 700, marginTop: 6, textTransform: 'uppercase', letterSpacing: 1 }}>
                                                    Table Open
                                                </div>
                                            )}
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                                                {highHand && (
                                                    <span style={{
                                                        display: 'inline-flex', alignItems: 'center', gap: 5,
                                                        padding: '4px 10px', borderRadius: 999,
                                                        background: 'rgba(34,211,238,0.16)', border: '1px solid rgba(34,211,238,0.45)',
                                                        fontSize: sp(12, 9), fontWeight: 700, color: '#22D3EE'
                                                    }}>
                                                        <Trophy size={12} /> High Hand: {highHand.notes || highHand.cards || 'Active'}{highHand.prize_amount ? ` ($${Number(highHand.prize_amount).toLocaleString()})` : ''}
                                                    </span>
                                                )}
                                                {waitlistCount > 0 && (
                                                    <span style={{
                                                        display: 'inline-flex', alignItems: 'center', gap: 5,
                                                        padding: '4px 10px', borderRadius: 999,
                                                        background: 'rgba(25,129,236,0.2)', border: '1px solid rgba(134,218,255,0.4)',
                                                        fontSize: sp(12, 9), fontWeight: 700, color: '#86DAFF'
                                                    }}>
                                                        <Users size={12} /> {waitlistCount} Waiting
                                                    </span>
                                                )}
                                            </div>
                                        </>
                                    )}
                                </div>

                                {/* Dealer badge */}
                                <div className={seatClass(50, 'ca-seat--dealer')} style={{
                                    position: 'absolute', top: dealerPos.top, left: dealerPos.left,
                                    transform: 'translate(-50%, -50%)', textAlign: 'center', width: sp(100, 40), zIndex: 3,
                                    display: 'flex', flexDirection: 'column', alignItems: 'center'
                                }}>
                                    {dealer?.photo_url ? (
                                        <div className="ca-seat__avatar" style={{
                                            width: sp(76, 24), height: sp(76, 24), borderRadius: '50%', margin: '0 auto 6px',
                                            border: '3px solid #F2F7FF',
                                            boxShadow: '0 2px 16px rgba(0,0,0,0.6), 0 0 20px rgba(25, 129, 236,0.3)',
                                            overflow: 'hidden'
                                        }}>
                                            <img src={dealer.photo_url} alt={dealer.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                        </div>
                                    ) : (
                                        <div className="ca-seat__avatar" style={clubArenaDealerPuckStyle(sp(64, 22), { margin: '0 auto 6px', opacity: dealer ? 1 : 0.6 })}>D</div>
                                    )}
                                    <div className="ca-seat__name" style={{ fontSize: sp(13, 8), fontWeight: 700, color: dealer ? '#86DAFF' : '#9FB3C8', maxWidth: sp(110, 40), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                        {dealer?.name || 'No Dealer'}
                                    </div>
                                </div>

                                {/* Seat badges (including Paused, Meal Break, Missed Blinds) */}
                                {seatArr.slice(0, seatPositions.length).map((seat, idx) => {
                                    const pos = seatPositions[idx];
                                    const isOccupied = !!seat.player;
                                    const firstName = seat.player?.player_name?.split(' ')[0] || '';
                                    const fullName = seat.player?.player_name || '';
                                    const leftPct = parseFloat(pos.left);
                                    const isLeftSide = leftPct < 25;
                                    const isRightSide = leftPct > 75;
                                    const badgeTransform = isLeftSide
                                        ? `translate(calc(-1 * ${sp(17)}), -50%)`
                                        : isRightSide
                                            ? `translate(calc(-100% + ${sp(17)}), -50%)`
                                            : 'translate(-50%, -50%)';
                                    const badgeDirection = isRightSide ? 'row-reverse' : 'row';

                                    const pStatus = seat.player?.status || seat.player?.session_status || 'active';
                                    const isPaused = pStatus === 'paused';
                                    const isMealBreak = pStatus === 'meal_break';
                                    const missedBlinds = Number(seat.player?.missed_blinds) || 0;

                                    let timerText = null, timerColor = null;
                                    if (isOccupied && seat.player?.time_remaining != null) {
                                        const rem = adjustTime(seat.player.time_remaining, pStatus);
                                        timerText = (rem <= 0 && !isPaused && !isMealBreak) ? 'EXPIRED' : formatTime(rem);
                                        timerColor = getTimerColor(rem, pStatus);
                                    }

                                    const isExpired = !isPaused && !isMealBreak && seat.player?.is_expired;
                                    const isCritical = !isPaused && !isMealBreak && seat.player?.is_critical;
                                    const seatAwayTimer = seatTimers[String(seat.number)] || null;
                                    const seatAwayRem = seatAwayTimer && now !== null
                                        ? Math.max(0, Math.ceil((seatAwayTimer.expiresAt - now) / 1000))
                                        : null;
                                    const seatAwayExpired = Boolean(seatAwayTimer && seatAwayRem !== null && seatAwayRem <= 0);
                                    const borderColor = seatAwayExpired
                                        ? '#EF4444'
                                        : seatAwayTimer
                                            ? '#22D3EE'
                                            : isOccupied
                                                ? (isExpired ? '#EF4444' : isPaused ? '#22D3EE' : isMealBreak ? '#5AA9FF' : isCritical ? '#22D3EE' : 'rgba(25, 129, 236,0.55)')
                                                : 'rgba(68,94,119,0.5)';

                                    return (
                                        <div
                                            key={seat.number}
                                            className={seatClass(leftPct)}
                                            onClick={() => isOccupied && setActiveSeatModal(seat)}
                                            style={{
                                            position: 'absolute', top: pos.top, left: pos.left,
                                            transform: badgeTransform, zIndex: 2,
                                            display: 'flex', flexDirection: badgeDirection, alignItems: 'center', gap: sp(10, 3),
                                            background: (isExpired || seatAwayExpired) ? 'rgba(239,68,68,0.18)' : 'rgba(10,24,41,0.92)',
                                            borderRadius: sp(14, 6),
                                            padding: `${sp(6, 2)} ${sp(12, 4)} ${sp(6, 2)} ${sp(6, 2)}`,
                                            border: `2px solid ${borderColor}`,
                                            backdropFilter: 'blur(8px)',
                                            minWidth: sp(90, 30),
                                            cursor: isOccupied ? 'pointer' : 'default',
                                            animation: (isExpired || seatAwayExpired) ? 'pulse-border 1.5s ease-in-out infinite' : 'none'
                                        }}>
                                            {/* Avatar circle */}
                                            <div className="ca-seat__avatar" style={{
                                                position: 'relative',
                                                width: sp(60, 20), height: sp(60, 20), borderRadius: '50%', flexShrink: 0,
                                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                background: isOccupied
                                                    ? 'linear-gradient(135deg, #1981EC 0%, #0C55C0 100%)'
                                                    : 'rgba(255,255,255,0.06)',
                                                border: `2px solid ${borderColor}`
                                            }}>
                                                {isOccupied ? (
                                                    <span style={{ fontSize: sp(26, 9), fontWeight: 800, color: '#fff' }}>{firstName.charAt(0).toUpperCase()}</span>
                                                ) : (
                                                    <span style={{ fontSize: sp(20, 8), fontWeight: 600, color: '#9FB3C8' }}>{seat.number}</span>
                                                )}
                                                {isOccupied && missedBlinds > 0 && (
                                                    <span style={{
                                                        position: 'absolute', top: -4, right: -4,
                                                        padding: '1px 5px', borderRadius: 999,
                                                        background: '#EF4444', color: '#fff',
                                                        fontSize: sp(10, 7), fontWeight: 900,
                                                        border: '2px solid #040D18'
                                                    }}>
                                                        MB {missedBlinds}
                                                    </span>
                                                )}
                                            </div>
                                            {/* Name + Status Badges + Timer */}
                                            <div className="ca-seat__text" style={{ overflow: 'hidden', textAlign: isRightSide ? 'right' : 'left' }}>
                                                <div className="ca-seat__name" style={{
                                                    fontSize: sp(15, 9), fontWeight: 600, lineHeight: 1.2,
                                                    color: isOccupied ? '#F2F7FF' : '#9FB3C8',
                                                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                                    maxWidth: sp(140, 40)
                                                }}>
                                                    {isOccupied ? fullName : 'Open'}
                                                </div>
                                                {isOccupied && (isPaused || isMealBreak) && (
                                                    <div className="ca-seat__meta" style={{
                                                        fontSize: sp(11, 8), fontWeight: 800,
                                                        color: isMealBreak ? '#5AA9FF' : '#22D3EE',
                                                        textTransform: 'uppercase', letterSpacing: 0.5, lineHeight: 1.2
                                                    }}>
                                                        {isMealBreak ? 'Meal Break' : 'Paused'}
                                                    </div>
                                                )}
                                                {seatAwayTimer && seatAwayRem !== null && (
                                                    <div className="ca-seat__meta" style={{
                                                        fontSize: sp(11, 8), fontWeight: 900, fontFamily: 'monospace',
                                                        color: seatAwayExpired ? '#EF4444' : '#22D3EE',
                                                        letterSpacing: 0.3, lineHeight: 1.2
                                                    }}>
                                                        {seatAwayExpired ? 'PICK UP 0:00' : `${seatAwayTimer.shortLabel} ${formatTime(seatAwayRem)}`}
                                                    </div>
                                                )}
                                                {isOccupied && seat.player?.is_tournament_player && (
                                                    <div className="ca-seat__meta" style={{
                                                        fontSize: sp(14, 8), fontWeight: 700, color: '#22D3EE',
                                                        fontFamily: 'monospace', lineHeight: 1.3
                                                    }}>
                                                        {Number(seat.player.current_chips || 0).toLocaleString()}
                                                    </div>
                                                )}
                                                {timerText && (
                                                    <div className="ca-seat__meta" style={{
                                                        fontSize: sp(14, 8), fontWeight: 700, color: timerColor,
                                                        fontFamily: 'monospace', lineHeight: 1.3
                                                    }}>
                                                        {timerText}
                                                    </div>
                                                )}
                                                {isOccupied && seat.player?.membership_tier && (
                                                    <div className="ca-seat__meta" style={{ fontSize: sp(11, 8), color: '#5AA9FF', fontWeight: 600 }}>
                                                        {seat.player.membership_tier}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                </div>
                )}

                {/* ── Promotion / Announcement Ticker (CSS Marquee) ─────── */}
                <div style={{
                    position: 'absolute', bottom: 0, left: 0, right: 0,
                    height: 44, display: 'flex', alignItems: 'center',
                    background: 'rgba(10,24,41,0.95)', borderTop: '1px solid rgba(68,94,119,0.5)',
                    overflow: 'hidden', whiteSpace: 'nowrap', zIndex: 15
                }}>
                    <div style={{
                        display: 'inline-flex', flexShrink: 0, willChange: 'transform',
                        animation: 'ticker-marquee 40s linear infinite'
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
                        background: toastMsg.type === 'success' ? '#5AA9FF' : '#EF4444',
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

                {/* ── Seat Away / TMW / Meal Lock Timer & ESC/POS Slip Modal ─────── */}
                {activeSeatModal && (() => {
                    const modalTimer = seatTimers[String(activeSeatModal.number)] || null;
                    const modalRem = modalTimer && now !== null
                        ? Math.max(0, Math.ceil((modalTimer.expiresAt - now) / 1000))
                        : null;
                    const modalExpired = Boolean(modalTimer && modalRem !== null && modalRem <= 0);
                    return (
                        <div onClick={() => setActiveSeatModal(null)} style={{ position: 'fixed', inset: 0, zIndex: 42, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
                            <div className="cmd-device-sheet cmd-device-form-sheet" onClick={e => e.stopPropagation()} style={{ border: '1px solid #445E77', borderRadius: 18, padding: 22, width: '100%', maxWidth: 420, display: 'flex', flexDirection: 'column', gap: 14 }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                    <div>
                                        <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>
                                            Seat {activeSeatModal.number} · {activeSeatModal.player?.player_name || 'Player'}
                                        </h3>
                                        {modalTimer && modalRem !== null && (
                                            <p style={{ margin: '4px 0 0', fontSize: 13, fontWeight: 800, fontFamily: 'monospace', color: modalExpired ? '#EF4444' : '#22D3EE' }}>
                                                {modalTimer.label} · {modalExpired ? '0:00 EXPIRED' : formatTime(modalRem)}
                                            </p>
                                        )}
                                    </div>
                                    <button type="button" onClick={() => setActiveSeatModal(null)} aria-label="Close" style={{ background: '#132A42', border: 'none', borderRadius: 8, padding: 6, color: '#BDD0E2', cursor: 'pointer' }}>
                                        <X size={18} />
                                    </button>
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                                    {SEAT_TIMER_PRESETS.map((preset) => (
                                        <button
                                            key={preset.kind} className="cmd-device-key" aria-pressed={modalTimer?.kind === preset.kind}
                                            type="button"
                                            disabled={preview}
                                            onClick={() => startSeatTimer(activeSeatModal.number, preset, activeSeatModal.player?.player_name)}
                                            style={{
                                                padding: '12px 8px', borderRadius: 12, cursor: 'pointer',
                                                border: `2px solid ${modalTimer?.kind === preset.kind ? '#22D3EE' : '#445E77'}`,
                                                color: '#F2F7FF', fontSize: 12, fontWeight: 700,
                                                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6
                                            }}
                                        >
                                            <Timer size={18} color="#22D3EE" />
                                            <span>{preset.label}</span>
                                        </button>
                                    ))}
                                </div>

                                {modalTimer && (
                                    <div style={{ display: 'flex', gap: 8 }}>
                                        {modalExpired && (
                                            <button
                                                type="button"
                                                disabled={preview || pickupCallSeat === activeSeatModal.number}
                                                onClick={() => callFloorToPickUp(activeSeatModal.number, modalTimer)} className="cmd-device-key" data-tone="danger"
                                                style={{
                                                    flex: 1, padding: '12px', borderRadius: 10, border: 'none', cursor: 'pointer',
                                                    color: '#fff', fontSize: 13, fontWeight: 800,
                                                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6
                                                }}
                                            >
                                                <Bell size={16} /> Call Floor To Pick Up
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            disabled={preview}
                                            onClick={() => clearSeatTimer(activeSeatModal.number)}
                                            style={{
                                                flex: 1, padding: '12px', borderRadius: 10, border: '1px solid #445E77',
                                                background: '#132A42', color: '#BDD0E2', fontSize: 13, fontWeight: 700, cursor: 'pointer'
                                            }}
                                        >
                                            Clear Timer
                                        </button>
                                    </div>
                                )}

                                <button
                                    type="button"
                                    disabled={printingSlip}
                                    onClick={() => handlePrintSeatSlip(activeSeatModal)} className="cmd-device-key" data-tone="primary"
                                    style={{
                                        padding: '12px', borderRadius: 12, border: '1px solid #22D3EE', cursor: 'pointer',
                                        color: '#F2F7FF', fontSize: 14, fontWeight: 700,
                                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8
                                    }}
                                >
                                    <Printer size={18} color="#22D3EE" /> ESC/POS Print Seat Slip
                                </button>
                            </div>
                        </div>
                    );
                })()}

                {/* ── Incoming QR Table Concierge Drawer ──────────────────── */}
                {conciergeOpen && (
                    <div
                        onClick={() => setConciergeOpen(false)}
                        style={{
                            position: 'fixed', inset: 0, zIndex: 43,
                            background: 'rgba(0,0,0,0.82)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            padding: 20
                        }}
                    >
                        <div
                            onClick={(e) => e.stopPropagation()}
                            role="dialog"
                            aria-modal="true"
                            aria-label="QR Table Concierge"
                            style={{ width: '100%', maxWidth: 580, maxHeight: '88vh', overflowY: 'auto' }}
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
                        </div>
                    </div>
                )}

                {/* ── Player Service Request Modal ──────────────────── */}
                {serviceOpen && (
                    <div onClick={() => setServiceOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
                        <div className="cmd-device-sheet cmd-device-form-sheet" onClick={e => e.stopPropagation()} style={{ border: '1px solid #445E77', borderRadius: 18, padding: 24, width: '100%', maxWidth: 400, display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>Table {tableNum} Service</h3>
                                <button type="button" onClick={() => setServiceOpen(false)} aria-label="Close" style={{ background: '#132A42', border: 'none', borderRadius: 8, padding: 6, color: '#BDD0E2', cursor: 'pointer' }}>
                                    <X size={18} />
                                </button>
                            </div>
                            {preview && <p role="status">Preview Mode. Open The Table Link On Its Tablet To Send Requests.</p>}
                            {data?.access === 'device' && <div aria-live="polite">
                                {data.pairing_label && <p>Paired Tablet {data.pairing_label}</p>}
                                {data.floor_call && <p>Last Floor Call · {data.floor_call.status.replace('_', ' ')}</p>}
                                {data.recent_service_requests === null ? 'Service Status Unavailable' :
                                    data.recent_service_requests?.map(r => <div key={r.id}>{r.request_type} · {r.status.replace('_', ' ')} · {new Date(r.created_at).toLocaleTimeString()}</div>)}
                            </div>}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                                {[
                                    { key: 'food', label: 'Food', Icon: UtensilsCrossed },
                                    { key: 'drink', label: 'Drink', Icon: Coffee },
                                    { key: 'chips', label: 'Chip Runner', Icon: Coins },
                                    ...(data?.access === 'device' ? [{ key: 'floor', label: 'Call Floor', Icon: Bell }] : [])
                                ].map(({ key, label, Icon }) => (
                                    <button key={key} type="button" onClick={() => setServiceType(key)} className="cmd-device-key" aria-pressed={serviceType === key} style={{
                                        padding: '12px 8px', borderRadius: 12, cursor: 'pointer',
                                        border: `2px solid ${serviceType === key ? '#86DAFF' : '#445E77'}`,
                                        color: '#F2F7FF', fontSize: 13, fontWeight: 700,
                                        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6
                                    }}>
                                        <Icon size={20} color="#86DAFF" /> {label}
                                    </button>
                                ))}
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                                {Array.from({ length: maxSeats }, (_, i) => String(i + 1)).map(s => (
                                    <button key={s} type="button" onClick={() => setServiceSeat(serviceSeat === s ? '' : s)} className="cmd-device-key" aria-pressed={serviceSeat === s} style={{
                                        padding: '8px 0', borderRadius: 8, cursor: 'pointer',
                                        border: `1px solid ${serviceSeat === s ? '#86DAFF' : '#445E77'}`,
                                        color: '#F2F7FF', fontSize: 12, fontWeight: 700
                                    }}>S{s}</button>
                                ))}
                            </div>
                            <input
                                type="text"
                                value={serviceNotes}
                                onChange={e => setServiceNotes(e.target.value)}
                                placeholder="Optional Order Or Chip Details..."
                                style={{ padding: '12px 14px', borderRadius: 10, background: '#040D18', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 14 }}
                            />
                            <button type="button" onClick={submitServiceRequest} className="cmd-device-key" data-tone="primary" disabled={serviceBusy || preview} style={{
                                padding: '14px', borderRadius: 12, border: 'none', cursor: 'pointer',
                                color: '#fff', fontSize: 15, fontWeight: 700,
                                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8
                            }}>
                                {serviceBusy ? <Loader2 size={18} /> : <CheckCircle2 size={18} />} Send Request
                            </button>
                        </div>
                    </div>
                )}

                {/* ── Flashing Ping Identify Modal ────────────────── */}
                {pingActive && !preview && (
                    <div
                        role="alertdialog"
                        aria-modal="true"
                        aria-label={`Identify This Tablet - Table ${tableNum}`}
                        data-testid="tablet-ping-modal"
                        style={{
                            position: 'fixed', inset: 0, zIndex: 48,
                            background: 'rgba(4,13,24,0.9)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            padding: 24,
                        }}
                    >
                        <div
                            style={{
                                width: '100%', maxWidth: 520,
                                borderRadius: 22, padding: 32,
                                background: '#0A1829',
                                border: '4px solid #22D3EE',
                                textAlign: 'center',
                                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16,
                                animation: 'ping-flash 0.9s ease-in-out infinite',
                            }}
                        >
                            <Radio size={56} color="#22D3EE" aria-hidden="true" />
                            <h2 style={{ margin: 0, fontSize: 30, fontWeight: 900, color: '#F2F7FF' }}>
                                Identify This Tablet - Table {tableNum}
                            </h2>
                            <p style={{ margin: 0, fontSize: 15, fontWeight: 600, color: '#BDD0E2' }}>
                                Floor Staff Pinged This Device From Table Tablets.
                            </p>
                            <SatinButton
                                variant="primary"
                                size="lg"
                                onClick={dismissPing}
                                style={{ minHeight: 52, minWidth: 220, marginTop: 8 }}
                            >
                                Dismiss Ping
                            </SatinButton>
                        </div>
                    </div>
                )}

                {/* ── Revoked / Reassigned Recovery Screen ─────────── */}
                {revokedState.revoked && !preview && (
                    <div
                        role="alertdialog"
                        aria-modal="true"
                        aria-label="This Tablet Was Revoked Or Reassigned"
                        data-testid="tablet-revoked-screen"
                        style={{
                            position: 'fixed', inset: 0, zIndex: 50,
                            background: 'rgba(4,13,24,0.97)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            padding: 24,
                        }}
                    >
                        <div
                            style={{
                                width: '100%', maxWidth: 480,
                                borderRadius: 20, padding: 32,
                                background: '#0A1829',
                                border: '2px solid #EF4444',
                                textAlign: 'center',
                                display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14,
                            }}
                        >
                            <ShieldOff size={52} color="#FCA5A5" aria-hidden="true" />
                            <h2 style={{ margin: 0, fontSize: 24, fontWeight: 900, color: '#F2F7FF' }}>
                                This Tablet Was Revoked Or Reassigned
                            </h2>
                            <p style={{ margin: 0, fontSize: 14, color: '#BDD0E2', lineHeight: 1.5 }}>
                                {revokedState.reason || 'This Tablet Credential Is No Longer Valid For This Table.'}
                            </p>
                            {revokedState.reassignedToTable && (
                                <div style={{
                                    padding: '6px 14px', borderRadius: 999,
                                    background: 'rgba(34,211,238,0.16)', border: '1px solid #22D3EE',
                                    color: '#86DAFF', fontSize: 13, fontWeight: 800,
                                }}>
                                    Reassigned To Table {revokedState.reassignedToTable}
                                </div>
                            )}
                            <div style={{ display: 'flex', gap: 10, width: '100%', marginTop: 10, flexWrap: 'wrap' }}>
                                <SatinButton
                                    variant="primary"
                                    size="lg"
                                    onClick={() => {
                                        clearDeviceCredential(venueId, tableNumber);
                                        clearRevokedState();
                                        router.push('/commander/table-tablets').catch(() => {});
                                    }}
                                    style={{ flex: 1, minHeight: 48 }}
                                >
                                    Re-Pair Tablet
                                </SatinButton>
                                <SatinButton
                                    variant="secondary"
                                    size="lg"
                                    onClick={() => {
                                        setPinValue('');
                                        setPinError('');
                                        setPinPurpose('pair');
                                        setPinOpen(true);
                                    }}
                                    style={{ flex: 1, minHeight: 48 }}
                                >
                                    Enter Staff PIN
                                </SatinButton>
                            </div>
                        </div>
                    </div>
                )}

                {/* ── PIN-Gated Dealer Mode Switch Modal ────────────── */}
                {pinOpen && (
                    <div onClick={() => setPinOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 55, background: 'rgba(0,0,0,0.86)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
                        <div className="cmd-device-sheet cmd-device-form-sheet" onClick={e => e.stopPropagation()} style={{ border: '1px solid #445E77', borderRadius: 18, padding: 24, width: '100%', maxWidth: 320, display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <div style={{ textAlign: 'center' }}>
                                <Lock size={28} color="#86DAFF" style={{ margin: '0 auto 8px' }} />
                                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>{pinPurpose === 'pair' ? 'Pair This Tablet' : 'Switch To Dealer Mode'}</h3>
                                <p style={{ margin: '4px 0 0', fontSize: 12, color: '#BDD0E2' }}>Enter Staff 4-Digit PIN</p>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'center', gap: 10 }}>
                                {[0, 1, 2, 3].map(i => (
                                    <div key={i} style={{
                                        width: 40, height: 48, borderRadius: 10,
                                        background: pinValue.length > i ? '#0C55C0' : '#040D18',
                                        border: `2px solid ${pinValue.length > i ? '#86DAFF' : '#445E77'}`,
                                        display: 'flex', alignItems: 'center', justifyContent: 'center'
                                    }}>
                                        {pinValue.length > i && <div style={{ width: 12, height: 12, borderRadius: '50%', background: '#fff' }} />}
                                    </div>
                                ))}
                            </div>
                            {pinError && <p style={{ margin: 0, fontSize: 12, fontWeight: 700, color: '#EF4444', textAlign: 'center' }}>{pinError}</p>}
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(d => (
                                    <button key={d} type="button" onClick={() => { if (pinValue.length < 4) { setPinValue(v => v + d); setPinError(''); } }} style={{
                                        padding: '12px 0', borderRadius: 10, background: '#132A42', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 20, fontWeight: 700, cursor: 'pointer'
                                    }}>{d}</button>
                                ))}
                                <button type="button" onClick={() => { setPinValue(''); setPinError(''); }} style={{
                                    padding: '12px 0', borderRadius: 10, background: '#132A42', border: '1px solid #445E77', color: '#EF4444', fontSize: 12, fontWeight: 700, cursor: 'pointer'
                                }}>Clear</button>
                                <button type="button" onClick={() => { if (pinValue.length < 4) { setPinValue(v => v + '0'); setPinError(''); } }} style={{
                                    padding: '12px 0', borderRadius: 10, background: '#132A42', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 20, fontWeight: 700, cursor: 'pointer'
                                }}>0</button>
                                <button type="button" aria-label="Backspace" onClick={() => { setPinValue(v => v.slice(0, -1)); setPinError(''); }} style={{
                                    padding: '12px 0', borderRadius: 10, background: '#132A42', border: '1px solid #445E77', color: '#86DAFF', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer'
                                }}><Delete size={18} /></button>
                            </div>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button type="button" onClick={() => setPinOpen(false)} style={{ flex: 1, padding: '12px', borderRadius: 10, background: '#132A42', border: 'none', color: '#BDD0E2', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
                                <button type="button" onClick={verifyPinAndSwitch} disabled={pinBusy || pinValue.length !== 4} style={{
                                    flex: 1, padding: '12px', borderRadius: 10, background: '#0C55C0', border: 'none', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer', opacity: pinBusy || pinValue.length !== 4 ? 0.5 : 1
                                }}>{pinBusy ? 'Checking...' : 'Unlock'}</button>
                            </div>
                        </div>
                    </div>
                )}
            </div>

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
          0%, 100% { border-color: #22D3EE; box-shadow: 0 0 0 0 rgba(34,211,238,0.35); }
          50% { border-color: #86DAFF; box-shadow: 0 0 42px 8px rgba(34,211,238,0.75); }
        }
        @keyframes ticker-marquee { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        ::-webkit-scrollbar { display: none; }
      `} />
        </>
    );
}

const fullScreenStyle = {
    position: 'fixed', inset: 0,
    display: 'flex', flexDirection: 'column',
    background: '#040D18', color: '#F2F7FF',
    fontFamily: 'Inter, sans-serif',
    overflow: 'hidden'
};
