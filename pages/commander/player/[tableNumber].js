/**
 * Player Table Display
 * /commander/player/[tableNumber]?venue=VENUE_ID
 *
 * Clean read-only player-facing table tablet display:
 * - Shows ALL seated players (active, paused, meal_break) with drift-free timers & status badges
 * - Displays live High Hand banner, Waitlist count, and active dealer
 * - Allows seated players to submit Food, Drink, or Chip Runner requests via POST /api/commander/services/request
 * - PIN-gated switch to Dealer Mode (/commander/dealer/[tableNumber]) — never exposes unguarded staff write actions or triggers 401 login redirects
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
const MysteryChestOverlay = dynamic(() => import('../../../src/components/commander/MysteryChestOverlay'), { ssr: false });
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  UtensilsCrossed, Coins, Lock, Loader2, Trophy, Users,
  Pause, AlertTriangle, X, CheckCircle2, Delete, ArrowLeftRight, Gavel, Sparkles, QrCode, Clock, ShieldOff
} from 'lucide-react';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData, getStaffSession, getToken } from '../../../src/lib/commander/clientAuth';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../../src/hooks/useClientNow';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import {
  CONCIERGE_REQUEST_TYPES,
  estimateConciergeEtaMinutes,
} from '../../../src/lib/commander/tableConcierge';
import useEscapeToClose from '../../../src/hooks/useEscapeToClose';
import { clearDeviceCredential, getDeviceCredential, pairDevice, storeDeviceCredential } from '../../../src/lib/commander/deviceCredentialClient';
import { createGuardedTabletFetch, parseRevocationResponse, useTabletOnlineStatus } from '../../../src/lib/commander/tabletDeviceHooks';
import {
  appendTelemetryQueryParams,
  buildTelemetryHeaders,
  collectTabletTelemetry,
} from '../../../src/lib/commander/tabletTelemetry';
import {
  extractLocalDeviceId,
  matchesDeviceRevokePayload,
  matchesFleetPowerPayload,
  subscribeTableSync,
} from '../../../src/lib/commander/tabletBroadcastClient';
import { clearTabletOfflineQueue } from '../../../src/lib/commander/tabletOfflineQueue';
import { useTabletKioskGuard } from '../../../src/lib/commander/tabletKioskGuard';
import TabletStatusStrip, { getTabletCopy, readStoredTabletLang, writeStoredTabletLang } from '../../../src/components/commander/tablets/TabletStatusStrip';
import { SatinButton, SatinDialog } from '../../../src/components/commander/shared/Satin';
import { STAFF_PIN_ENTRY_MAX } from '../../../src/lib/commander/staffPinRules';
import { useIdlePrivacyClear } from '../../../src/lib/commander/useIdlePrivacyClear';

function isJaqkDemoPlayerSession() {
  if (typeof window === 'undefined') return false;
  try {
    const raw = getStaffSession();
    if (!raw) return false;
    const staff = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!staff || Number(staff.venue_id) !== 1996) return false;
    const email = String(staff.email || '').toLowerCase();
    if (email === 'daniel@bekavactrading.com') return false;
    return Boolean(staff.is_demo === true || email === 'demo@clubjaqk.com' || window.localStorage?.getItem('commander_demo_mode') === 'jaqk');
  } catch {
    return false;
  }
}

const PlayerTableLeaguesDrawer = dynamic(
  () => import('../../../src/components/commander/player/PlayerTableLeaguesDrawer'),
  { ssr: false }
);
const TableRulesCard = dynamic(
  () => import('../../../src/components/commander/tablets/TableRulesCard'),
  { ssr: false }
);

function formatCountdown(seconds) {
  if (seconds === null || seconds === undefined) return '--:--';
  if (seconds <= 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatElapsed(startedAt, nowMs) {
  if (!startedAt) return '--:--';
  const elapsed = Math.max(0, Math.floor((nowMs - new Date(startedAt).getTime()) / 1000));
  const h = Math.floor(elapsed / 3600);
  const m = Math.floor((elapsed % 3600) / 60);
  const s = elapsed % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function getSeatPositions(count) {
  const positions = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * 2 * Math.PI - Math.PI / 2;
    positions.push({ x: 50 + Math.cos(angle) * 42, y: 50 + Math.sin(angle) * 38, seat: i + 1 });
  }
  return positions;
}

function getTimeColor(seconds, status) {
  if (status === 'paused' || status === 'meal_break') return '#1054AE';
  if (seconds === null || seconds === undefined) return '#2A4560';
  if (seconds <= 0) return '#EF4444';
  if (seconds <= 300) return '#EF4444';
  if (seconds <= 900) return '#FCA5A5';
  return '#1054AE';
}

function formatChipsCompact(chips) {
  const n = Number(chips);
  if (!Number.isFinite(n) || n <= 0) return '--';
  if (n >= 1000) return `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}K`;
  return n.toLocaleString();
}

function formatDealerTime(startedAt, nowMs) {
  if (!startedAt) return '';
  const diffMs = Math.max(0, nowMs - new Date(startedAt).getTime());
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'Just Started';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hours}h ${mins}m`;
}

function extractErr(json, fallback) {
  const e = json?.error;
  if (!e) return json?.message || fallback;
  if (typeof e === 'string') return e;
  return e.message || fallback;
}

// Public session IDs identify seats, so also check the displayed name.
function sameOccupant(a, b) {
  return a === b || Boolean(a && b && Number(a.seat_number) === Number(b.seat_number)
    && a.session_id === b.session_id && a.entry_id === b.entry_id && a.player_name === b.player_name);
}

export default function PlayerTableDisplay() {
  const { query } = useRouter();
  // Next reuses this page across table links. Never render the previous
  // roster (or its drafts) while loading another room/table.
  return <PlayerTable key={JSON.stringify([query.venue || query.venue_id, query.tableNumber])} />;
}

function PlayerTable() {
  // Clear any short-TTL staff session created by a kiosk PIN handoff as soon
  // as the browser returns to the player-facing table display.
  useEffect(() => {
    if (typeof window === 'undefined') return;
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
  }, []);
  useEffect(() => { busEmit.sessionStart('commander-player-tableNumber'); }, []);
  const router = useRouter();
  // Both spellings are in use on room links; accept either.
  const { tableNumber } = router.query;
  const queryVenue = router.query.venue || router.query.venue_id;
  const [players, setPlayers] = useState([]);
  const [table, setTable] = useState(null);
  const [dealer, setDealer] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [venueType, setVenueType] = useState('texas');
  const [highHand, setHighHand] = useState(null);
  const [waitlistCount, setWaitlistCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState(null);
  const [now, setNow] = useClientNow();
  const [nowMs, setNowMs] = useState(0);
  const lastFetchAtRef = useRef(0);
  const wakeLockRef = useRef(null);
  const wakeLockReqIdRef = useRef(0);
  const [wakeLockActive, setWakeLockActive] = useState(false);

  // Wave 4: EN/ES language toggle, connection status, high-hand ticker, remote revoke wipe & kiosk guard
  const [tabletLang, setTabletLang] = useState('en');
  const langInitRef = useRef(false);
  const [syncStatus, setSyncStatus] = useState('polling');
  const syncStatusRef = useRef('polling');
  syncStatusRef.current = syncStatus;
  const telemetryRef = useRef(null);
  const [lastSyncedAtMs, setLastSyncedAtMs] = useState(0);
  const [highHandTicker, setHighHandTicker] = useState(null);
  const [tabletOps, setTabletOps] = useState(null);
  const [nextTournament, setNextTournament] = useState(null);
  const [remoteRevoked, setRemoteRevoked] = useState(null);
  const [powerModeCommand, setPowerModeCommand] = useState(null);

  // Read-only Player Info modal (shows timer + quick service request for that seat)
  const [selectedPlayer, setSelectedPlayer] = useState(null);

  const rawPlaqueSeat = router.query?.seat;
  const parsedPlaqueSeat = parseInt(Array.isArray(rawPlaqueSeat) ? rawPlaqueSeat[0] : rawPlaqueSeat, 10);
  const queryPlaqueSeat = Number.isInteger(parsedPlaqueSeat) && parsedPlaqueSeat >= 1 && parsedPlaqueSeat <= 10
    ? String(parsedPlaqueSeat)
    : '';
  const [plaqueSeatUnlocked, setPlaqueSeatUnlocked] = useState(false);
  const lockedPlaqueSeat = queryPlaqueSeat && !plaqueSeatUnlocked ? queryPlaqueSeat : '';

  // Table-Side Service & Runner Order Quick Drawer
  const [serviceModalOpen, setServiceModalOpen] = useState(false);
  const [leaguesDrawerOpen, setLeaguesDrawerOpen] = useState(false);
  const [serviceSeat, setServiceSeat] = useState('');
  const [serviceType, setServiceType] = useState('food');
  const [payWithComps, setPayWithComps] = useState(false);
  const [serviceNotes, setServiceNotes] = useState('');
  const [serviceSending, setServiceSending] = useState(false);
  const [statusToast, setStatusToast] = useState(null);

  // Table-Side QR Concierge Interactive Card
  const [conciergeType, setConciergeType] = useState('chip_runner');
  const [conciergeSeat, setConciergeSeat] = useState('');
  const [conciergeNote, setConciergeNote] = useState('');
  const [conciergeAmount, setConciergeAmount] = useState('');
  const [conciergeSending, setConciergeSending] = useState(false);
  const [conciergeRequests, setConciergeRequests] = useState([]);
  const [conciergePendingCount, setConciergePendingCount] = useState(0);

  // Lock & pre-select player seat when launched from a Per-Seat Table QR Plaque (?seat=N)
  useEffect(() => {
    if (!lockedPlaqueSeat) return;
    setServiceSeat(lockedPlaqueSeat);
    setConciergeSeat(lockedPlaqueSeat);
  }, [lockedPlaqueSeat]);

  // A draft for one occupant must not follow a chair to another occupant.
  const priorRoster = useRef(players);
  useEffect(() => {
    const prior = priorRoster.current;
    priorRoster.current = players;
    const changed = seat => seat && !sameOccupant(
      prior.find(p => Number(p.seat_number) === Number(seat)),
      players.find(p => Number(p.seat_number) === Number(seat))
    );
    if (changed(serviceSeat)) {
      setServiceModalOpen(false);
      setServiceSeat(lockedPlaqueSeat || '');
      setServiceNotes('');
      setPayWithComps(false);
    }
    if (changed(conciergeSeat)) {
      setConciergeSeat(lockedPlaqueSeat || '');
      setConciergeNote('');
      setConciergeAmount('');
    }
  }, [players, serviceSeat, conciergeSeat, lockedPlaqueSeat]);

  // PIN-Gated Switch To Dealer Mode Or In-Place Tablet Pairing
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinPurpose, setPinPurpose] = useState('dealer'); // 'dealer' | 'pair'
  // Escape closes the topmost dialog (QA wave 2 A18).
  useEscapeToClose([
    [pinModalOpen, () => setPinModalOpen(false)],
    [leaguesDrawerOpen, () => setLeaguesDrawerOpen(false)],
    [serviceModalOpen, () => setServiceModalOpen(false)],
    [selectedPlayer, () => setSelectedPlayer(null)],
  ]);
  const [pinValue, setPinValue] = useState('');
  const [pinError, setPinError] = useState('');
  const [pinBusy, setPinBusy] = useState(false);

  // 60-second idle privacy auto-clear for open player lookup / service / PIN panels
  useIdlePrivacyClear({
    enabled: Boolean(selectedPlayer || serviceModalOpen || leaguesDrawerOpen || pinModalOpen),
    timeoutMs: 60000,
    onIdleClear: () => {
      setSelectedPlayer(null);
      setServiceModalOpen(false);
      setLeaguesDrawerOpen(false);
      setPinModalOpen(false);
      setPinValue('');
      setPinError('');
    },
  });

  const isTexas = venueType === 'texas';

  // Resolve venue_id from ?venue= query param or staff storage without triggering duplicate fetch loops.
  // Preserve ONLY non-PII venue_id across revocation wipes so on-device PIN recovery works without ?venue=.
  const [staffVenueId] = useState(() => {
    try { return getStaffData()?.venue_id || null; } catch { return null; }
  });
  const lastKnownVenueIdRef = useRef(null);
  const rawVenueId = queryVenue || table?.venue_id || staffVenueId || null;
  if (rawVenueId) lastKnownVenueIdRef.current = rawVenueId;
  const effectiveVenueId = rawVenueId || lastKnownVenueIdRef.current || null;
  const venueIdRef = useRef(effectiveVenueId);
  useEffect(() => { venueIdRef.current = effectiveVenueId; }, [effectiveVenueId]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Synchronous lockout ref so a revoked player kiosk NEVER auto-dismisses
  // its zero-PII lockout overlay or re-hydrates table data on public 200 polls.
  const isRevokedRef = useRef(false);

  // An outstanding device response cannot undo a later remote wipe.
  // Order table and concierge snapshots independently within a pairing.
  const pairingEpoch = useRef(0);
  const tableRead = useRef(0);
  const queueRead = useRef(0);
  const currentEpoch = useCallback(epoch => mountedRef.current && epoch === pairingEpoch.current, []);

  // Shared Zero-PII wipe invoked by BOTH Realtime device_revoked AND HTTP 401/403 revocation responses.
  const wipeLocalPlayerState = useCallback(({ reason = '' } = {}) => {
    isRevokedRef.current = true;
    pairingEpoch.current++;
    setLoading(false);
    setLastSyncedAtMs(0);
    lastFetchAtRef.current = 0;
    setFetchError(null);
    setVenueName('');
    setNextTournament(null);
    setTabletOps(null);
    setStatusToast(null);
    setServiceSeat('');
    setServiceNotes('');
    setPayWithComps(false);
    setConciergeSeat('');
    setConciergeNote('');
    setConciergeAmount('');
    setServiceSending(false);
    setConciergeSending(false);
    setPinBusy(false);
    setPinError('');
    const activeVid = venueIdRef.current || lastKnownVenueIdRef.current || queryVenue || '';
    if (activeVid) lastKnownVenueIdRef.current = activeVid;
    clearDeviceCredential(activeVid, tableNumber);
    if (activeVid && tableNumber) clearTabletOfflineQueue(activeVid, tableNumber);
    clearTabletOfflineQueue();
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
          if (k && (
            k.startsWith('commander_device_credential')
            || k.startsWith('commander_seat_timers_')
            || k.startsWith('commander_pending_actions_v1')
          )) {
            keysToRemove.push(k);
          }
        }
        for (const k of keysToRemove) {
          window.localStorage.removeItem(k);
        }
      } catch { /* ignore */ }
    }
    setPlayers([]);
    setTable(null);
    setDealer(null);
    setHighHand(null);
    setHighHandTicker(null);
    setWaitlistCount(0);
    setConciergeRequests([]);
    setConciergePendingCount(0);
    setSelectedPlayer(null);
    setServiceModalOpen(false);
    setLeaguesDrawerOpen(false);
    setPinModalOpen(false);
    setPinValue('');
    setRemoteRevoked({
      reason: reason || 'Tablet Unpaired - Scan Or Enter Manager PIN',
    });
  }, [queryVenue, tableNumber]);
  const wipeLocalPlayerStateRef = useRef(wipeLocalPlayerState);
  wipeLocalPlayerStateRef.current = wipeLocalPlayerState;

  useEffect(() => {
    if (!statusToast) return;
    const t = setTimeout(() => setStatusToast(null), 4000);
    return () => clearTimeout(t);
  }, [statusToast]);

  // Fetch all tablet data via plain public fetch (NEVER commanderFetch on unauthenticated player tablets)
  const fetchDataRef = useRef(null);
  const fetchData = useCallback(async (signal) => {
    if (!router.isReady || !tableNumber) return;
    const isDemoSession = isJaqkDemoPlayerSession();
    if (isDemoSession) {
      isRevokedRef.current = false;
      clearDeviceCredential('1996', tableNumber);
    }
    const vid = queryVenue || venueIdRef.current || lastKnownVenueIdRef.current || (isDemoSession ? '1996' : '');
    if (isRevokedRef.current && !getDeviceCredential(vid, tableNumber)) {
      setLoading(false);
      return;
    }
    const epoch = pairingEpoch.current;
    const request = ++tableRead.current;
    const token = getDeviceCredential(vid, tableNumber);
    const isCurrent = () => currentEpoch(epoch) && !signal?.aborted && request === tableRead.current
      && token === getDeviceCredential(vid, tableNumber);
    try {
      const venueParam = vid ? `&venue_id=${encodeURIComponent(vid)}` : '';
      const fetchOpts = signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {};
      const baseUrl = `/api/commander/dealer/tablet-data?table=${tableNumber}${venueParam}`;
      const liveTelemetry = telemetryRef.current;
      const url = liveTelemetry ? appendTelemetryQueryParams(baseUrl, liveTelemetry) : baseUrl;
      const demoStaffHdr = isDemoSession ? getStaffSession() : '';
      const telemetryHeaders = {
        ...(liveTelemetry ? buildTelemetryHeaders(liveTelemetry) : {}),
        ...(demoStaffHdr ? { 'x-staff-session': demoStaffHdr } : {}),
      };
      // A paired tablet proves its room and table with its device credential;
      // an unpaired one gets the minimized view.
      const guardedFetch = createGuardedTabletFetch({
        venueId: vid,
        tableNumber,
        onRevoked: (_status, revJson) => {
          if (!currentEpoch(epoch) || isDemoSession) return;
          wipeLocalPlayerStateRef.current?.({
            reason: extractErr(revJson, 'Tablet Unpaired - Scan Or Enter Manager PIN'),
          });
        },
      });
      const res = await guardedFetch(url, { ...fetchOpts, headers: telemetryHeaders });
      const json = await res.json().catch(() => ({}));
      if (!isCurrent()) return;
      if (!res.ok || !json.success) {
        const parsedRev = parseRevocationResponse(res.status, json);
        if (parsedRev.isRevoked) {
          wipeLocalPlayerStateRef.current?.({ reason: parsedRev.reason });
          setLoading(false);
          return;
        }
        setFetchError(extractErr(json, 'Connection Issue - Retrying...'));
        setLoading(false);
        return;
      }
      const d = apiData(json);
      if (isRevokedRef.current && d.access === 'public') {
        setLoading(false);
        return;
      }
      if (!d.table || Number(d.table.table_number) !== Number(tableNumber)
          || (vid && d.table.venue_id != null && String(vid) !== String(d.table.venue_id))
          || !Array.isArray(d.players)) {
        setFetchError('Connection Issue - Retrying...');
        return;
      }
      if (d.table?.venue_id) lastKnownVenueIdRef.current = d.table.venue_id;
      if (d.access === 'device' || d.access === 'staff') {
        isRevokedRef.current = false;
        setRemoteRevoked(null);
      }
      const roster = d.players.filter(p => p && Number.isInteger(Number(p.seat_number)) && Number(p.seat_number) > 0);
      setPlayers(roster);
      setSelectedPlayer(previous => previous && (roster.find(p => sameOccupant(p, previous)) || null));
      setTable(d.table || null);
      setDealer(d.dealer || null);
      if (d.venue_name) setVenueName(d.venue_name);
      if (d.venue_type) setVenueType(d.venue_type);
      setHighHand(d.high_hand || null);
      setHighHandTicker(d.high_hand_ticker || d.high_hand || null);
      setTabletOps(d.tablet_ops && typeof d.tablet_ops === 'object' ? d.tablet_ops : {});
      setNextTournament(d.next_tournament || null);
      setWaitlistCount(Number(d.waitlist_count) || 0);
      const syncedNow = Date.now();
      lastFetchAtRef.current = syncedNow;
      setLastSyncedAtMs(syncedNow);
      setNowMs(syncedNow);
      setFetchError(null);
    } catch (err) {
      if (isCurrent() && err?.name !== 'AbortError') {
        console.warn('[player/[tableNumber]]', err);
        setFetchError('Connection Lost - Retrying...');
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [router.isReady, tableNumber, queryVenue, currentEpoch]);
  fetchDataRef.current = fetchData;

  // Redeem short-lived ?pair= code on mount and strip immediately from browser URL bar
  const pairAttemptedRef = useRef('');
  const rawPairCode = typeof router.query.pair === 'string' ? router.query.pair.trim() : '';
  useEffect(() => {
    if (!router.isReady || !tableNumber || !rawPairCode) return;
    const attemptKey = `${tableNumber}:${rawPairCode}`;
    if (pairAttemptedRef.current === attemptKey) return;
    pairAttemptedRef.current = attemptKey;

    if (typeof window !== 'undefined' && window.history?.replaceState) {
      try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('pair');
        window.history.replaceState(window.history.state, '', `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
      } catch { /* ignore */ }
    }

    const epoch = pairingEpoch.current;
    let resolvedVenueForUrl = queryVenue || '';
    (async () => {
      try {
        const res = await fetch('/api/commander/dealer/device-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'redeem_pairing_code',
            pairing_code: rawPairCode,
            table_number: Number(tableNumber),
            ...(queryVenue ? { venue_id: queryVenue } : {}),
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!currentEpoch(epoch)) return;
        const payload = apiData(json);
        const mintedToken = String(payload?.device_token || payload?.token || payload?.credential || '').trim();
        const targetVenue = payload?.venue_id || queryVenue || venueIdRef.current || lastKnownVenueIdRef.current || '';
        const targetTable = payload?.table_number ?? Number(tableNumber);
        if (res.ok && json?.success && mintedToken && targetVenue && Number(targetTable) === Number(tableNumber)
            && (!queryVenue || String(queryVenue) === String(targetVenue))) {
          if (!resolvedVenueForUrl) resolvedVenueForUrl = String(targetVenue);
          const stored = storeDeviceCredential(targetVenue, mintedToken, payload?.expires_at || null, targetTable);
          if (stored) {
            isRevokedRef.current = false;
            lastKnownVenueIdRef.current = targetVenue;
            venueIdRef.current = targetVenue;
            setRemoteRevoked(null);
            setStatusToast({ type: 'success', text: 'Tablet Paired With This Table' });
            fetchDataRef.current?.();
          } else {
            setStatusToast({ type: 'error', text: 'Pairing Code Expired Or Invalid - Regenerate Sheet' });
          }
        } else {
          setStatusToast({
            type: 'error',
            text: extractErr(json, 'Pairing Code Expired Or Invalid - Regenerate Sheet'),
          });
        }
      } catch {
        if (currentEpoch(epoch)) {
          setStatusToast({ type: 'error', text: 'Pairing Code Expired Or Invalid - Regenerate Sheet' });
        }
      } finally {
        if (currentEpoch(epoch)) {
          const nextQuery = { tableNumber: String(tableNumber) };
          if (resolvedVenueForUrl) nextQuery.venue = String(resolvedVenueForUrl);
          router.replace(
            { pathname: '/commander/player/[tableNumber]', query: nextQuery },
            undefined,
            { shallow: true }
          ).catch(() => {});
        }
      }
    })();
  }, [router, router.isReady, tableNumber, rawPairCode, queryVenue, currentEpoch]);

  // Pair this tablet silently when the browser already holds a staff session for this room.
  // Never override an explicit `?pair=` redemption flow (valid or failed).
  useEffect(() => {
    if (!router.isReady || isJaqkDemoPlayerSession() || !tableNumber || !effectiveVenueId || rawPairCode || pairAttemptedRef.current) return undefined;
    if (isRevokedRef.current || getDeviceCredential(effectiveVenueId, tableNumber)) return undefined;
    const epoch = pairingEpoch.current;
    const staffSess = getStaffSession();
    if (!staffSess) return undefined;
    let cancelled = false;
    pairDevice({ venueId: effectiveVenueId, tableNumber: Number(tableNumber), staffSession: staffSess, bearer: getToken() })
      .then((ok) => { if (ok && !cancelled && currentEpoch(epoch)) fetchData(); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [router.isReady, tableNumber, effectiveVenueId, fetchData, rawPairCode, currentEpoch]);

  useEffect(() => {
    if (!router.isReady || !tableNumber) return;
    const ctrl = new AbortController();
    fetchData(ctrl.signal);
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchData(ctrl.signal);
    }, 15000);
    return () => {
      ctrl.abort();
      clearInterval(poll);
    };
  }, [router.isReady, tableNumber, fetchData]);

  // Monotonic 1s UI clock (pauses when tab is hidden; no state mutation of player objects)
  useEffect(() => {
    setNowMs(Date.now());
    const ticker = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setNow(new Date());
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(ticker);
  }, [setNow]);

  const { isOnline } = useTabletOnlineStatus({
    onReconnect: () => fetchData(),
  });

  useEffect(() => {
    if (langInitRef.current || typeof window === 'undefined') return;
    try {
      const stored = window.localStorage.getItem('commander_tablet_lang');
      if (stored) {
        langInitRef.current = true;
        setTabletLang(readStoredTabletLang(stored));
        return;
      }
    } catch { /* ignore */ }
    if (tabletOps === null) return;
    langInitRef.current = true;
    setTabletLang(readStoredTabletLang(tabletOps?.default_tablet_language || 'en'));
  }, [tabletOps]);

  const {
    dimmed: kioskDimmed,
    wake: wakeKioskDim,
    driftOffset: dimDriftOffset,
    bootVersion,
    kioskRootStyle,
  } = useTabletKioskGuard({
    tableStatus: table?.status || '',
    playerCount: players.length,
    preview: false,
    idleDimMinutes: Number(tabletOps?.idle_tablet_dim_minutes) || 15,
    powerModeCommand,
  });

  // Collect live device telemetry safely for periodic heartbeats
  useEffect(() => {
    let cancelled = false;
    const refreshTelemetry = () => {
      collectTabletTelemetry({
        wakeLockActive,
        syncMode: isOnline ? syncStatusRef.current : 'offline',
        appVersion: bootVersion,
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
  }, [wakeLockActive, isOnline, syncStatus, bootVersion]);

  useCommanderSync(effectiveVenueId || '', () => fetchData(), { entities: ['tables', 'dealers', 'high_hands', 'tournaments'] });

  // Supabase Realtime with debounced refetch
  const refetchTimer = useRef(null);
  const scheduleRefetch = useCallback(() => {
    if (refetchTimer.current) clearTimeout(refetchTimer.current);
    refetchTimer.current = setTimeout(() => { fetchData(); }, 400);
  }, [fetchData]);

  useEffect(() => {
    if (typeof window === 'undefined' || !router.isReady || !tableNumber) return undefined;
    let disposed = false;
    let reconnects = 0;
    const MAX_RECONNECT = 3;
    let currentChannel = null;
    let unsubBroadcast = null;
    let reconnectTimer = null;
    let activeClient = null;

    function connectChannel() {
      if (disposed || !activeClient) return;
      if (currentChannel) {
        try { activeClient.removeChannel(currentChannel); } catch { /* ignore */ }
      }
      let channel = activeClient
        .channel(`player-${tableNumber}-${Date.now()}`)
        .on('postgres_changes', {
          event: '*', schema: 'public',
          table: 'commander_table_sessions',
          filter: `table_number=eq.${tableNumber}`
        }, () => scheduleRefetch())
        .on('postgres_changes', {
          event: '*', schema: 'public',
          table: 'commander_dealer_rotations',
          filter: `table_number=eq.${tableNumber}`
        }, () => scheduleRefetch())
        .on('postgres_changes', {
          event: '*', schema: 'public',
          table: 'commander_tournament_entries',
          filter: `table_number=eq.${tableNumber}`
        }, () => scheduleRefetch());
      if (effectiveVenueId) {
        channel = channel
          .on('postgres_changes', {
            event: '*', schema: 'public',
            table: 'commander_games',
            filter: `venue_id=eq.${effectiveVenueId}`
          }, () => scheduleRefetch())
          .on('postgres_changes', {
            event: '*', schema: 'public',
            table: 'commander_tournaments',
            filter: `venue_id=eq.${effectiveVenueId}`
          }, () => scheduleRefetch())
          .on('postgres_changes', {
            event: '*', schema: 'public',
            table: 'commander_high_hands',
            filter: `venue_id=eq.${effectiveVenueId}`
          }, () => scheduleRefetch());
      }
      channel.subscribe((status) => {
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

    import('../../../src/lib/supabase')
      .then((mod) => {
        const supabase = mod?.supabase || mod?.default || null;
        if (disposed || !supabase) return;
        activeClient = supabase;
        connectChannel();
        unsubBroadcast = effectiveVenueId
          ? subscribeTableSync(supabase, effectiveVenueId, tableNumber, (payload) => {
                if (disposed) return;
                const evt = String(payload?.event_type || payload?.reason || '');
                if (evt === 'device_revoked') {
                  if (isJaqkDemoPlayerSession()) return;
                  const localDeviceId = extractLocalDeviceId(getDeviceCredential(effectiveVenueId, tableNumber));
                  if (!matchesDeviceRevokePayload(payload, { tableNumber, localDeviceId })) return;
                  wipeLocalPlayerStateRef.current?.({
                    reason: payload?.reason || 'Tablet Unpaired - Scan Or Enter Manager PIN',
                  });
                  return;
                }
                if (evt === 'fleet_power_mode') {
                  if (!matchesFleetPowerPayload(payload, tableNumber)) return;
                  const nextMode = String(payload?.mode || '').toLowerCase();
                  if (nextMode === 'dim' || nextMode === 'wake') {
                    setPowerModeCommand({ mode: nextMode, ts: Date.now() });
                  }
                  return;
                }
                scheduleRefetch();
              },
              {
                onStatusChange: (nextStatus) => {
                  if (!disposed) setSyncStatus(nextStatus);
                },
              }
            )
          : null;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (refetchTimer.current) clearTimeout(refetchTimer.current);
      if (typeof unsubBroadcast === 'function') {
        try { unsubBroadcast(); } catch { /* ignore */ }
      }
      if (currentChannel && activeClient) {
        try { activeClient.removeChannel(currentChannel); } catch { /* ignore */ }
      }
    };
  }, [router.isReady, tableNumber, effectiveVenueId, scheduleRefetch]);

  // Wake lock with monotonic request token + visibilitychange cleanup (zero sentinel leak!)
  useEffect(() => {
    let active = true;
    const releaseWakeLock = () => {
      const existing = wakeLockRef.current;
      wakeLockRef.current = null;
      if (existing) {
        try { existing.release?.().catch?.(() => {}); } catch { /* ignore */ }
      }
      if (active) setWakeLockActive(false);
    };
    const requestWakeLock = async () => {
      if (!active || typeof navigator === 'undefined' || !navigator?.wakeLock?.request) return;
      const reqToken = ++wakeLockReqIdRef.current;
      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (!active || wakeLockReqIdRef.current !== reqToken) {
          try { sentinel?.release?.().catch?.(() => {}); } catch { /* ignore */ }
          return;
        }
        releaseWakeLock();
        wakeLockRef.current = sentinel;
        setWakeLockActive(true);
        if (typeof sentinel.addEventListener === 'function') {
          sentinel.addEventListener('release', () => {
            if (wakeLockRef.current === sentinel) wakeLockRef.current = null;
            if (active) setWakeLockActive(false);
          });
        }
      } catch {
        if (active) setWakeLockActive(false);
      }
    };
    requestWakeLock();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') requestWakeLock();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      active = false;
      wakeLockReqIdRef.current += 1;
      document.removeEventListener('visibilitychange', handleVisibility);
      releaseWakeLock();
    };
  }, []);

  // Monotonic remaining time calculation (freezes when paused or meal_break)
  const getLiveRemaining = (player) => {
    if (!player || player.time_remaining === null || player.time_remaining === undefined) return null;
    const st = player.status || player.session_status || 'active';
    if (st === 'paused' || st === 'meal_break') return Math.max(0, player.time_remaining);
    if (!lastFetchAtRef.current || !nowMs) return Math.max(0, player.time_remaining);
    const elapsed = Math.max(0, Math.floor((nowMs - lastFetchAtRef.current) / 1000));
    return Math.max(0, player.time_remaining - elapsed);
  };

  // Fetch Table-Side QR Concierge queue status for this table
  const fetchConciergeQueue = useCallback(async (signal) => {
    const vid = queryVenue || venueIdRef.current || '';
    if (!router.isReady || !tableNumber || !vid) return;
    if (isRevokedRef.current) return;
    const epoch = pairingEpoch.current;
    const request = ++queueRead.current;
    try {
      const fetchOpts = signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {};
      const res = await fetch(
        `/api/commander/player/table-concierge?venue_id=${encodeURIComponent(vid)}&table_number=${encodeURIComponent(tableNumber)}`,
        fetchOpts
      );
      const json = await res.json().catch(() => ({}));
      if (!currentEpoch(epoch) || signal?.aborted || request !== queueRead.current || !res.ok || !json.success) return;
      const d = apiData(json);
      setConciergeRequests(asArray(d.requests));
      setConciergePendingCount(Number(d.venue_pending_count) || 0);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[player/[tableNumber]] concierge queue fetch error:', err);
      }
    }
  }, [router.isReady, tableNumber, queryVenue, currentEpoch]);

  useEffect(() => {
    if (!router.isReady || !tableNumber || !effectiveVenueId) return;
    const ctrl = new AbortController();
    fetchConciergeQueue(ctrl.signal);
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchConciergeQueue(ctrl.signal);
    }, 15000);
    return () => {
      ctrl.abort();
      clearInterval(poll);
    };
  }, [router.isReady, tableNumber, effectiveVenueId, fetchConciergeQueue]);

  // Submit Table-Side QR Concierge Request
  const submitConciergeRequest = async () => {
    const epoch = pairingEpoch.current;
    if (isRevokedRef.current) return;
    if (!effectiveVenueId || !tableNumber) {
      setStatusToast({ type: 'error', text: 'Table Venue Not Loaded Yet.' });
      return;
    }
    if (conciergeSending) return;
    setConciergeSending(true);
    try {
      const parsedAmount = conciergeType === 'chip_runner' && conciergeAmount !== ''
        ? Number(conciergeAmount)
        : 0;
      const res = await fetch('/api/commander/player/table-concierge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(effectiveVenueId),
          table_number: parseInt(tableNumber, 10),
          seat_number: conciergeSeat ? parseInt(conciergeSeat, 10) : null,
          request_type: conciergeType,
          note: conciergeNote.trim(),
          amount_usd: Number.isFinite(parsedAmount) && parsedAmount >= 0 ? parsedAmount : 0,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!currentEpoch(epoch)) return;
      if (!res.ok || !json.success) {
        setStatusToast({ type: 'error', text: extractErr(json, 'Concierge Request Failed') });
        return;
      }
      const d = apiData(json);
      const created = d.request || null;
      const etaMin = d.eta_minutes ?? created?.eta_minutes ?? estimateConciergeEtaMinutes(conciergeType, conciergePendingCount);
      queueRead.current++;
      setConciergeRequests(asArray(d.requests));
      setConciergePendingCount(Number(d.venue_pending_count) || 0);
      setConciergeNote('');
      setConciergeAmount('');
      const typeLabel = created?.label || CONCIERGE_REQUEST_TYPES.find((t) => t.key === conciergeType)?.label || 'Concierge Service';
      setStatusToast({
        type: 'success',
        text: json.duplicate
          ? `${typeLabel} Already Active · Est. Arrival: ${etaMin} Min`
          : `${typeLabel} Sent · Est. Arrival: ${etaMin} Min`,
      });
    } catch {
      if (currentEpoch(epoch)) setStatusToast({ type: 'error', text: 'Network Error. Please Try Again.' });
    } finally {
      if (currentEpoch(epoch)) setConciergeSending(false);
    }
  };

  // Submit Table-Side Service & Runner Order Request
  const submitServiceRequest = async () => {
    const epoch = pairingEpoch.current;
    if (isRevokedRef.current) return;
    if (!effectiveVenueId || !tableNumber) {
      setStatusToast({ type: 'error', text: 'Table Venue Not Loaded Yet.' });
      return;
    }
    const typeLabels = {
      food: 'Food & Drink',
      chips: 'Chip Runner',
      table_change: 'Brush / Table Change',
      floor: 'Floor Ruling',
    };
    const typeLabel = typeLabels[serviceType] || 'Service';
    setServiceSending(true);
    try {
      const detailsPayload = {
        ...(serviceNotes.trim() ? { notes: serviceNotes.trim() } : {}),
        pay_with_comps: payWithComps,
        payment_preference: payWithComps ? 'comps' : 'cash',
      };
      const guardedFetch = createGuardedTabletFetch({
        venueId: effectiveVenueId,
        tableNumber,
        onRevoked: (_status, revJson) => {
          if (!currentEpoch(epoch)) return;
          wipeLocalPlayerStateRef.current?.({
            reason: extractErr(revJson, 'Tablet Unpaired - Scan Or Enter Manager PIN'),
          });
        },
      });
      const demoStaffHdr = isJaqkDemoPlayerSession() ? getStaffSession() : '';
      const res = await guardedFetch('/api/commander/services/request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(demoStaffHdr ? { 'x-staff-session': demoStaffHdr } : {}),
        },
        body: JSON.stringify({
          venue_id: effectiveVenueId,
          table_number: parseInt(tableNumber, 10),
          seat_number: serviceSeat ? parseInt(serviceSeat, 10) : null,
          request_type: serviceType,
          source: 'table_tablet',
          details: detailsPayload
        })
      });
      const json = await res.json().catch(() => ({}));
      if (!currentEpoch(epoch)) return;
      if (!res.ok || !json.success) {
        setStatusToast({ type: 'error', text: extractErr(json, 'Service Request Failed') });
        return;
      }
      const compsTag = payWithComps ? ' (Pay With Comps)' : '';
      setStatusToast({
        type: 'success',
        text: `${typeLabel} Requested For Table ${tableNumber}${serviceSeat ? ` Seat ${serviceSeat}` : ''}${compsTag}!`
      });
      setServiceModalOpen(false);
      setServiceNotes('');
      setPayWithComps(false);
    } catch {
      if (currentEpoch(epoch)) setStatusToast({ type: 'error', text: 'Network Error. Please Try Again.' });
    } finally {
      if (currentEpoch(epoch)) setServiceSending(false);
    }
  };

  // PIN-Gated Switch To Dealer Mode Or In-Place Tablet Pairing Recovery
  const handleVerifyDealerPin = async () => {
    const epoch = pairingEpoch.current;
    const cleanPin = String(pinValue || '').replace(/\D/g, '');
    if (cleanPin.length !== STAFF_PIN_ENTRY_MAX) {
      setPinError('Enter A 4-Digit Staff PIN');
      return;
    }
    const targetVenueId = effectiveVenueId || lastKnownVenueIdRef.current || undefined;
    setPinBusy(true);
    setPinError('');
    try {
      const res = await fetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin_code: cleanPin,
          venue_id: targetVenueId,
          purpose: 'override',
        })
      });
      if (!currentEpoch(epoch)) return;
      if (res.status >= 500) {
        setPinError('Server Error Checking PIN. Try Again.');
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (!currentEpoch(epoch)) return;
      const payload = apiData(json);
      const staffObj = payload.staff || payload.session || null;
      if (res.ok && json.success && payload.valid !== false && staffObj?.id) {
        const pairVenueId = targetVenueId || staffObj.venue_id || undefined;
        if (pairVenueId) lastKnownVenueIdRef.current = pairVenueId;
        // Any staff PIN entered on this tablet pairs it with its table.
        const paired = await pairDevice({ venueId: pairVenueId, tableNumber: Number(tableNumber), staffSession: staffObj });
        if (!currentEpoch(epoch)) return;
        if (pinPurpose === 'pair') {
          setPinModalOpen(false);
          setPinValue('');
          if (paired) {
            isRevokedRef.current = false;
            setRemoteRevoked(null);
            setStatusToast({ type: 'success', text: 'Tablet Paired With This Table' });
            fetchData();
          } else {
            setStatusToast({ type: 'error', text: 'Could Not Pair This Tablet - Try Again' });
          }
          return;
        }
        if (typeof window !== 'undefined') {
          try {
            const persistedStaff = {
              ...staffObj,
              auth_type: staffObj.auth_type || 'pin',
              pin_verified: true,
              ...(payload.permissions ? { permissions: payload.permissions } : {}),
            };
            window.localStorage.setItem('commander_staff', JSON.stringify(persistedStaff));
            window.sessionStorage.setItem('commander_kiosk_pin_handoff', '1');
            if (payload.venue && typeof payload.venue === 'object') {
              window.localStorage.setItem('commander_venue', JSON.stringify(payload.venue));
            }
            if (staffObj.venue_id !== undefined && staffObj.venue_id !== null) {
              window.localStorage.setItem('commander_active_venue_id', String(staffObj.venue_id));
            }
          } catch { /* ignore unavailable storage */ }
        }
        setPinModalOpen(false);
        setPinValue('');
        router.push(`/commander/dealer/${tableNumber}`);
      } else {
        setPinError(extractErr(json, 'Invalid Staff PIN'));
      }
    } catch {
      if (currentEpoch(epoch)) setPinError('Network Error - Try Again');
    } finally {
      if (currentEpoch(epoch)) setPinBusy(false);
    }
  };

  const goFullscreen = () => {
    try {
      const p = document.documentElement.requestFullscreen?.();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* ignore */ }
  };

  const maxSeats = table?.max_seats || 9;
  const seatPositions = getSeatPositions(maxSeats);
  const isTournamentTable = table?.mode === 'tournament' || players.some((p) => Boolean(p?.is_tournament_player));
  const isTournamentSeat = (p) => Boolean(p?.is_tournament_player || table?.mode === 'tournament');
  const isPendingVerificationSeat = (p) => Boolean(isTournamentSeat(p) && (p?.pending_verification === true || p?.verified === false));
  const copy = getTabletCopy(tabletLang);

  // Immutable sorted player list for bottom bar (NEVER mutate React state array!)
  const sortedPlayers = [...players].sort((a, b) => {
    if (isTournamentTable) return (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0);
    if (isTexas) return (getLiveRemaining(a) ?? Infinity) - (getLiveRemaining(b) ?? Infinity);
    return new Date(a.started_at || 0).getTime() - new Date(b.started_at || 0).getTime();
  });

  if (loading) {
    return (
      <main className="min-h-screen bg-[#040D18] flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-10 h-10 text-[#F2F7FF] animate-spin mx-auto mb-3" />
          <p className="text-sm text-[#BDD0E2]">Loading Table {tableNumber || ''}...</p>
        </div>
      </main>
    );
  }

  return (
    <>
      {table && <MysteryChestOverlay role="display" released={!table.tournament_id} venueId={effectiveVenueId} tableNumber={tableNumber}
        tournamentId={table.tournament_type === 'mystery_bounty' ? table.tournament_id : null} />}
      <SEOHead
        title={`Table ${tableNumber || ''} - Player Display | Club Commander`}
        description="Read-Only Player Table Display With Live Timers, High Hand, And Service Requests."
        noindex={true}
      />

      <InlineStyle css={`
        body { overflow: hidden; }
        @keyframes pulse-expired { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
        .expired-pulse { animation: pulse-expired 1s ease-in-out infinite; }
        @keyframes ring-pulse { 0% { transform: scale(1); opacity: 0.6; } 100% { transform: scale(1.4); opacity: 0; } }
      `} />

      <div
        role="button"
        tabIndex={0}
        aria-label="Enter Fullscreen Player Display"
        onClick={goFullscreen}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            goFullscreen();
          }
        }}
        style={kioskRootStyle}
        className="relative h-screen bg-[#040D18] text-[#F2F7FF] font-sans select-none overflow-y-auto lg:overflow-hidden flex flex-col">

        {!remoteRevoked && <>
        <div onClick={(e) => e.stopPropagation()} className="flex-shrink-0">
          <TabletStatusStrip
            syncStatus={syncStatus}
            isOnline={isOnline}
            queuedCount={0}
            lastSyncedAtMs={lastSyncedAtMs}
            nowMs={nowMs}
            highHandTicker={highHandTicker}
            isTournamentTable={isTournamentTable}
            lang={tabletLang}
            onChangeLang={(nextLang) => { langInitRef.current = true; setTabletLang(writeStoredTabletLang(nextLang)); }}
            compact
          />
        </div>

        {/* Header */}
        <div className="cmd-device-band bg-[#0C55C0] px-3 lg:px-6 py-3 flex flex-col lg:flex-row lg:items-center gap-2 justify-between flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <h1 className="text-xl lg:text-2xl font-bold text-white shrink-0">Table {tableNumber}</h1>
            <span className="text-sm text-white/85 truncate">
              {venueName ? `${venueName} · ` : ''}{table?.game_title || `${String(table?.game_type || 'NLH').toUpperCase()} ${table?.stakes || ''}`} · {players.length}/{maxSeats}
            </span>
            {!isTexas && (
              <span className="text-xs bg-white/20 px-2 py-0.5 rounded-full uppercase tracking-wider font-semibold">
                {venueType === 'charity' ? 'Charity' : 'Home Game'}
              </span>
            )}
            {waitlistCount > 0 && (
              <span className="inline-flex items-center gap-1 text-xs bg-[#040D18]/40 border border-[#1054AE]/40 text-[#F2F7FF] px-2.5 py-0.5 rounded-full font-bold">
                <Users className="w-3.5 h-3.5" /> {waitlistCount} {copy.waiting}
              </span>
            )}
          </div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-xl lg:text-2xl font-mono font-bold tabular-nums text-white">
              {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
            </p>
            <SatinButton variant="secondary"
              type="button"
              onClick={(e) => { e.stopPropagation(); setPinValue(''); setPinError(''); setPinPurpose('dealer'); setPinModalOpen(true); }}
              aria-label="Dealer Mode"
              title="Switch To Dealer Mode (PIN Required)"
              className="px-3 py-1.5 rounded-lg border border-white/25 text-xs font-semibold text-white flex items-center gap-1.5 hover:bg-[#040D18]/60"
            >
              <Lock className="w-3.5 h-3.5" /> {copy.dealerMode}
            </SatinButton>
          </div>
        </div>

        {/* Dealer + High Hand + Player Service Bar */}
        <div className="cmd-device-band bg-[#0A1829] border-b border-[#445E77] px-3 lg:px-5 py-2.5 flex flex-wrap items-center justify-between gap-3 flex-shrink-0">
          <div className="flex items-center gap-4 min-w-0">
            <div className="flex items-center gap-2.5">
              <div className={`w-9 h-9 rounded-full flex items-center justify-center border-2 ${dealer ? 'bg-[#1054AE]/20 border-[#1054AE]/60 text-[#F2F7FF]' : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'} font-bold text-sm`}>
                D
              </div>
              <div>
                <p className="text-sm font-bold text-white leading-tight">{dealer?.name || copy.noDealerAssigned}</p>
                {dealer?.started_at && (
                  <p className="text-xs text-[#BDD0E2] leading-tight">Dealer · {formatDealerTime(dealer.started_at, nowMs || Date.now())}</p>
                )}
              </div>
            </div>

            {highHand && (
              <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#040D18] border border-[#1054AE]/40">
                <Trophy className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                <span className="text-xs font-bold text-[#F2F7FF] uppercase">{copy.highHand}:</span>
                <span className="text-xs font-semibold text-white truncate max-w-[200px]">
                  {highHand.notes || highHand.cards || copy.active}
                  {highHand.prize_amount ? ` ($${Number(highHand.prize_amount).toLocaleString()})` : ''}
                </span>
              </div>
            )}
          </div>

          {table && !table.tournament_id && (
            <div className="w-full">
              <TableRulesCard table={table} compact />
            </div>
          )}

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap w-full lg:w-auto items-stretch gap-2">
            {lockedPlaqueSeat && (
              <SatinButton variant="secondary"
                type="button"
                data-testid="player-plaque-seat-lock"
                onClick={(e) => { e.stopPropagation(); setPlaqueSeatUnlocked(true); }}
                className="px-3 py-2 rounded-lg border border-[#1054AE] text-xs font-bold text-[#F2F7FF]"
              >
                Seat {lockedPlaqueSeat} Locked
              </SatinButton>
            )}
            <SatinButton variant="secondary"
              type="button"
              data-testid="player-tablet-leagues-btn"
              onClick={(e) => { e.stopPropagation(); setLeaguesDrawerOpen(true); }}
              className="px-3.5 py-2 rounded-lg border border-[#1054AE]/60 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 active:bg-[#1B3753]"
            >
              <Trophy className="w-4 h-4 text-[#F2F7FF]" />
              {tabletLang === 'es' ? 'Ligas De Póker' : 'Poker Leagues'}
            </SatinButton>
            <SatinButton variant="secondary"
              type="button"
              onClick={(e) => { e.stopPropagation(); setServiceType('food'); setServiceSeat(lockedPlaqueSeat || ''); setPayWithComps(false); setServiceModalOpen(true); }}
              className="px-3.5 py-2 rounded-lg border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 active:bg-[#1B3753]"
            >
              <UtensilsCrossed className="w-4 h-4 text-[#F2F7FF]" /> {copy.foodAndDrink}
            </SatinButton>
            <SatinButton variant="primary"
              type="button"
              onClick={(e) => { e.stopPropagation(); setServiceType('chips'); setServiceSeat(lockedPlaqueSeat || ''); setPayWithComps(false); setServiceModalOpen(true); }}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold text-white flex items-center gap-1.5 active:bg-[#0A4AA8]"
            >
              <Coins className="w-4 h-4" /> {copy.chipRunner}
            </SatinButton>
            <SatinButton variant="primary"
              type="button"
              onClick={(e) => { e.stopPropagation(); setServiceType('floor'); setServiceSeat(lockedPlaqueSeat || ''); setPayWithComps(false); setServiceModalOpen(true); }}
              className="px-3.5 py-2 rounded-lg border border-[#1054AE]/50 text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 active:bg-[#1B3753]"
            >
              <Gavel className="w-4 h-4" /> {copy.tableService}
            </SatinButton>
          </div>
        </div>

        {/* Non-fatal Connection Banner */}
        {fetchError && (
          <div className="bg-[#EF4444]/15 border-b border-[#EF4444]/40 px-5 py-1.5 flex items-center justify-center gap-2 text-xs text-[#EF4444] font-semibold">
            <AlertTriangle className="w-3.5 h-3.5" /> {fetchError}
          </div>
        )}

        {/* Status Toast */}
        {statusToast && (
          <div className="fixed top-28 left-1/2 -translate-x-1/2 z-50 px-5 py-3 rounded-xl border-2 text-sm font-semibold text-white shadow-xl flex items-center gap-2"
            style={{
              background: statusToast.type === 'success' ? '#0A1829' : '#2A1015',
              borderColor: statusToast.type === 'success' ? '#1054AE' : '#EF4444'
            }}>
            {statusToast.type === 'success'
              ? <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />
              : <AlertTriangle className="w-4 h-4 text-[#EF4444]" />}
            <span>{statusToast.text}</span>
          </div>
        )}

        {/* Main: Read-Only Seat Map + Table-Side QR Concierge Card */}
        <main className="shrink-0 lg:flex-1 flex flex-col lg:flex-row items-center justify-center gap-4 px-3 lg:px-5 py-3 lg:overflow-hidden">
          <div className="flex-1 w-full flex items-center justify-center min-w-0">
          <div className="cmd-player-map relative w-full max-w-2xl" style={{ aspectRatio: '16/10' }}>
            {/* Table felt */}
            <div className="absolute inset-[10%] rounded-[50%] bg-[var(--cmd-surface-2)] border-2 border-[#1054AE]/40" />

            {/* Center label */}
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-center">
              <p className="text-base font-bold text-white/75 uppercase tracking-[0.25em]">Table {tableNumber}</p>
              <p className="text-xs text-[#F2F7FF]/70 font-semibold mt-1">
                {table?.game_title || `${String(table?.game_type || 'NLH').toUpperCase()} ${table?.stakes || ''}`}
              </p>
            </div>

            {/* Seats */}
            {seatPositions.map(pos => {
              const player = players.find(p => Number(p.seat_number) === pos.seat);
              const t = getLiveRemaining(player);
              const isTournPlayer = isTournamentSeat(player);
              const isPendingVerify = isPendingVerificationSeat(player);
              const pStatus = player?.status || player?.session_status || 'active';
              const isPaused = !isTournPlayer && pStatus === 'paused';
              const isMealBreak = !isTournPlayer && pStatus === 'meal_break';
              const color = isTournPlayer
                ? (isPendingVerify ? '#FCA5A5' : '#1054AE')
                : (isTexas ? getTimeColor(t, pStatus) : '#1054AE');
              const isExpired = !isTournPlayer && isTexas && !isPaused && !isMealBreak && t !== null && t <= 0;
              const isCritical = !isTournPlayer && isTexas && !isPaused && !isMealBreak && t !== null && t <= 300 && t > 0;
              const missedBlinds = Number(player?.missed_blinds) || 0;

              return (
                <div key={pos.seat} className="cmd-player-seat absolute flex flex-col items-center"
                  style={{ left: `${pos.x}%`, top: `${pos.y}%`, transform: 'translate(-50%, -50%)' }}>
                  {!player ? (
                    <div className="w-16 h-16 rounded-full bg-white/5 border border-[#445E77]/60 flex flex-col items-center justify-center" aria-label={`Seat ${pos.seat} Open`}>
                      <span className="text-xs font-bold text-[#BDD0E2]/60">S{pos.seat}</span>
                      <span className="text-[10px] text-[#BDD0E2]/85">{copy.open}</span>
                    </div>
                  ) : (
                    <>
                      <div
                        className={`relative w-16 h-16 rounded-full flex items-center justify-center border-2 cursor-pointer ${isExpired ? 'expired-pulse' : ''}`}
                        style={{ backgroundColor: `${color}18`, borderColor: `${color}80` }}
                        onClick={(e) => { e.stopPropagation(); setSelectedPlayer(player); }}
                        role="button"
                        tabIndex={0}
                        aria-label={`Seat ${pos.seat} - ${player.player_name || 'Player'}`}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedPlayer(player); } }}
                      >
                        <span className="text-sm font-mono font-bold tabular-nums" style={{ color }}>
                          {isTournPlayer
                            ? formatChipsCompact(player.current_chips)
                            : isTexas
                              ? (isExpired ? 'OUT' : formatCountdown(t))
                              : formatElapsed(player.started_at, nowMs || Date.now())}
                        </span>

                        {isCritical && (
                          <div className="absolute inset-0 rounded-full border-2 opacity-0"
                            style={{ borderColor: color, animation: 'ring-pulse 1.5s ease-out infinite' }} />
                        )}

                        {!isTournPlayer && missedBlinds > 0 && (
                          <span className="absolute -top-1.5 -right-1.5 px-1.5 py-0.5 rounded-full bg-[#EF4444] text-white text-[10px] font-extrabold border border-[#040D18]">
                            MB {missedBlinds}
                          </span>
                        )}
                      </div>

                      <span className="text-xs text-white mt-1 max-w-[88px] truncate text-center font-semibold">
                        {player.player_name}
                      </span>
                      <div className="flex items-center gap-1 mt-0.5">
                        <span className="text-[10px] text-[#BDD0E2]/70">S{pos.seat}</span>
                        {isTournPlayer ? (
                          <span
                            className="px-1.5 py-0.2 rounded text-[10px] font-bold"
                            style={{
                              backgroundColor: isPendingVerify ? 'rgba(239,68,68,0.18)' : 'rgba(16,84,174,0.2)',
                              color: isPendingVerify ? '#FCA5A5' : '#F2F7FF',
                            }}
                          >
                            {isPendingVerify ? 'Pending Verification' : 'Active'}
                          </span>
                        ) : (
                          <>
                            {isPaused && (
                              <span className="px-1.5 py-0.2 rounded bg-[#1054AE]/20 text-[#F2F7FF] text-[10px] font-bold">Paused</span>
                            )}
                            {isMealBreak && (
                              <span className="px-1.5 py-0.2 rounded bg-[#1054AE]/20 text-[#F2F7FF] text-[10px] font-bold">Meal</span>
                            )}
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          </div>

          {/* Sleek Table-Side QR Concierge Interactive Card */}
          <aside
            onClick={(e) => e.stopPropagation()}
            aria-label="Table-Side QR Concierge"
            className="w-full lg:w-[340px] xl:w-[360px] flex-shrink-0 bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 flex flex-col gap-3 max-h-full overflow-y-auto"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-[#0C55C0]/25 border border-[#1054AE]/50 flex items-center justify-center flex-shrink-0">
                  <QrCode className="w-4 h-4 text-[#F2F7FF]" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-white leading-tight truncate">{copy.tableSideConcierge}</h2>
                  <p className="text-[11px] text-[#BDD0E2] leading-tight">
                    Est. Arrival: {estimateConciergeEtaMinutes(conciergeType, conciergePendingCount)} Min
                  </p>
                </div>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#132A42] border border-[#1054AE]/40 text-[#F2F7FF] flex-shrink-0">
                {conciergeRequests.length > 0 ? `${conciergeRequests.length} Active` : 'Ready'}
              </span>
            </div>

            {/* 5 Concierge Request Buttons */}
            <div className="grid grid-cols-2 gap-1.5">
              {CONCIERGE_REQUEST_TYPES.map((item) => {
                const selected = conciergeType === item.key;
                const IconMap = {
                  chip_runner: Coins,
                  floor_ruling: Gavel,
                  drink_food: UtensilsCrossed,
                  table_change: ArrowLeftRight,
                  seat_lock_15m: Clock,
                };
                const TypeIcon = IconMap[item.key] || QrCode;
                return (
                  <SatinButton variant={selected ? 'primary' : 'secondary'}
                    key={item.key}
                    type="button"
                    onClick={() => setConciergeType(item.key)}
                    className={`px-2.5 py-2 rounded-xl border text-left flex items-center gap-2 transition-colors ${
                      selected
                        ? 'border-[#1054AE] text-white'
                        : 'border-[#445E77] text-[#BDD0E2]'
                    }`}
                  >
                    <TypeIcon className={`w-4 h-4 flex-shrink-0 ${selected ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`} />
                    <span className="text-[11px] font-bold leading-tight">{item.label}</span>
                  </SatinButton>
                );
              })}
            </div>

            {/* Optional Seat Selector */}
            <div>
              <label className="text-[11px] font-semibold text-[#BDD0E2] block mb-1">Seat Number (Optional)</label>
              <div className="flex flex-wrap gap-1">
                <SatinButton variant={conciergeSeat === '' ? 'primary' : 'secondary'}
                  type="button"
                  disabled={Boolean(lockedPlaqueSeat)}
                  onClick={() => { if (!lockedPlaqueSeat) setConciergeSeat(''); }}
                  className={`px-2 py-1 rounded-md text-[11px] font-bold border ${
                    conciergeSeat === ''
                      ? 'border-[#1054AE] text-white'
                      : 'border-[#445E77] text-[#BDD0E2]'
                  }`}
                >
                  Any
                </SatinButton>
                {Array.from({ length: Math.min(10, maxSeats) }, (_, i) => String(i + 1)).map((s) => (
                  <SatinButton variant={conciergeSeat === s ? 'primary' : 'secondary'}
                    key={s}
                    type="button"
                    disabled={Boolean(lockedPlaqueSeat) && String(lockedPlaqueSeat) !== s}
                    onClick={() => { if (!lockedPlaqueSeat) setConciergeSeat(conciergeSeat === s ? '' : s); }}
                    className={`px-2 py-1 rounded-md text-[11px] font-bold border ${
                      conciergeSeat === s
                        ? 'border-[#1054AE] text-white'
                        : 'border-[#445E77] text-[#BDD0E2]'
                    }`}
                  >
                    S{s}
                  </SatinButton>
                ))}
              </div>
            </div>

            {/* Optional Amount For Chip Runner + Quick Note */}
            {conciergeType === 'chip_runner' && (
              <input
                type="number"
                min="0"
                step="25"
                value={conciergeAmount}
                onChange={(e) => setConciergeAmount(e.target.value)}
                placeholder="Chip Amount USD (Optional)"
                aria-label="Chip Amount USD"
                className="w-full px-3 py-2 rounded-xl bg-[#040D18] border border-[#445E77] text-white text-xs placeholder-[#BDD0E2]/55 focus:outline-none focus:border-[#1054AE]"
              />
            )}

            <input
              type="text"
              maxLength={140}
              value={conciergeNote}
              onChange={(e) => setConciergeNote(e.target.value)}
              placeholder="Drink, Chips Or Seat Request"
              aria-label="Concierge Quick Note"
              className="w-full px-3 py-2 rounded-xl bg-[#040D18] border border-[#445E77] text-white text-xs placeholder-[#BDD0E2]/55 focus:outline-none focus:border-[#1054AE]"
            />

            <SatinButton variant="primary"
              type="button"
              onClick={submitConciergeRequest}
              disabled={conciergeSending}
              className="w-full py-2.5 rounded-xl border border-[#1054AE]/60 text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              {conciergeSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" />}
              {conciergeSending ? 'Sending Request...' : copy.sendConciergeRequest}
            </SatinButton>

            {/* Live Request Status + Est. Arrival Badge */}
            {conciergeRequests.length > 0 && (
              <div className="border-t border-[#445E77]/60 pt-2.5 space-y-1.5">
                <p className="text-[11px] font-bold text-[#F2F7FF] uppercase tracking-wider">Live Table Requests</p>
                {conciergeRequests.slice(0, 4).map((req) => (
                  <div
                    key={req.id}
                    className="px-2.5 py-2 rounded-xl bg-[#040D18] border border-[#445E77]/80 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white truncate">
                        {req.label}{req.seat_number ? ` · Seat ${req.seat_number}` : ''}
                      </p>
                      <p className="text-[10px] text-[#BDD0E2] truncate">
                        {req.status === 'acknowledged' ? 'Staff On The Way' : 'Pending Dispatch'}
                        {req.note ? ` · ${req.note}` : ''}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-[#132A42] border border-[#1054AE]/50 text-[#F2F7FF] text-[10px] font-bold whitespace-nowrap flex-shrink-0">
                      Est. Arrival: {req.eta_minutes} Min
                    </span>
                  </div>
                ))}
              </div>
            )}
          </aside>
        </main>

        {/* Bottom Player Roster Strip */}
        {sortedPlayers.length > 0 && (
          <div className="bg-[#0A1829] border-t border-[#445E77] px-5 py-2.5 flex-shrink-0">
            <div className="flex flex-wrap gap-2.5 justify-center">
              {sortedPlayers.map(p => {
                const t = getLiveRemaining(p);
                const isTournPlayer = isTournamentSeat(p);
                const isPendingVerify = isPendingVerificationSeat(p);
                const pStatus = p.status || p.session_status || 'active';
                const isPaused = !isTournPlayer && (pStatus === 'paused' || pStatus === 'meal_break');
                const color = isTournPlayer
                  ? (isPendingVerify ? '#FCA5A5' : '#1054AE')
                  : (isTexas ? getTimeColor(t, pStatus) : '#1054AE');
                const isExpired = !isTournPlayer && isTexas && !isPaused && t !== null && t <= 0;
                return (
                  <SatinButton
                    key={p.entry_id || p.session_id || p.seat_number}
                    variant={isExpired ? 'danger' : 'secondary'}
                    size="sm"
                    onClick={(e) => { e.stopPropagation(); setSelectedPlayer(p); }}
                    className={`flex items-center gap-2 px-3.5 py-1.5 rounded-xl cursor-pointer ${isExpired ? 'expired-pulse' : ''}`}
                  >
                    <span className="text-xs text-[#BDD0E2]">S{p.seat_number}</span>
                    <span className="text-sm font-semibold text-white">{p.player_name?.split(' ')[0]}</span>
                    {!isTournPlayer && pStatus === 'paused' && <Pause className="w-3.5 h-3.5 text-[#F2F7FF]" />}
                    {!isTournPlayer && pStatus === 'meal_break' && <UtensilsCrossed className="w-3.5 h-3.5 text-[#F2F7FF]" />}
                    {isTournPlayer && (
                      <span
                        className="text-[10px] font-bold px-1.5 py-0.5 rounded"
                        style={{
                          backgroundColor: isPendingVerify ? 'rgba(239,68,68,0.18)' : 'rgba(16,84,174,0.2)',
                          color: isPendingVerify ? '#FCA5A5' : '#F2F7FF',
                        }}
                      >
                        {isPendingVerify ? 'Pending Verification' : 'Active'}
                      </span>
                    )}
                    <span
                      className={`text-base font-mono font-bold tabular-nums ${isExpired ? 'text-white' : ''}`}
                      style={isExpired ? undefined : { color }}
                    >
                      {isTournPlayer
                        ? (Number(p.current_chips) > 0 ? Number(p.current_chips).toLocaleString() : '--')
                        : isTexas
                          ? (isExpired ? 'EXPIRED' : formatCountdown(t))
                          : formatElapsed(p.started_at, nowMs || Date.now())}
                    </span>
                  </SatinButton>
                );
              })}
            </div>
          </div>
        )}

        </>}
        {/* Instant Remote Revoke Wipe Recovery Screen (Zero PII) */}
        {remoteRevoked && (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="Tablet Unpaired - Scan Or Enter Manager PIN"
            data-testid="player-remote-revoked-screen"
            data-dark-surface="true"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 55,
              background: '#040D18',
              display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
            }}
          >
            <div className="bg-[#0A1829] border-2 border-[#EF4444] rounded-2xl p-7 max-w-md w-full text-center space-y-4">
              <ShieldOff className="w-12 h-12 text-[#FCA5A5] mx-auto" aria-hidden="true" />
              <h2 className="text-xl font-black text-[#F2F7FF]">
                Tablet Unpaired - Scan Or Enter Manager PIN
              </h2>
              <p className="text-sm text-[#BDD0E2]">{remoteRevoked.reason}</p>
              <SatinButton
                variant="primary"
                size="lg"
                onClick={() => {
                  setPinValue('');
                  setPinError('');
                  setPinPurpose('pair');
                  setPinModalOpen(true);
                }}
                style={{ minHeight: 48 }}
                className="w-full py-3 rounded-xl font-bold"
              >
                Enter Manager PIN
              </SatinButton>
            </div>
          </div>
        )}

        {/* Overnight Dim / Burn-In Overlay */}
        {kioskDimmed && !remoteRevoked && (
          <div
            role="button"
            tabIndex={0}
            aria-label="Wake Dimmed Player Display"
            data-testid="player-kiosk-dim-overlay"
            data-dark-surface="true"
            onClick={(e) => { e.stopPropagation(); wakeKioskDim(); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); wakeKioskDim(); } }}
            style={{
              position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 52,
              background: 'rgba(4,13,24,0.96)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <div style={{
              transform: `translate(${dimDriftOffset.x}px, ${dimDriftOffset.y}px)`,
              transition: 'transform 1.2s ease-in-out',
              textAlign: 'center',
              padding: 24,
            }}>
              <p className="text-xs font-bold uppercase tracking-widest text-[#9FB3C8]">
                {venueName || 'Poker Room'} · Table {tableNumber}
              </p>
              <p className="text-5xl font-mono font-black text-[#BDD0E2] mt-2">
                {formatClientTime(now, { hour: 'numeric', minute: '2-digit' })}
              </p>
              {nextTournament && (
                <p className="text-sm font-bold text-[#BDD0E2] mt-4">
                  Next Event: {nextTournament.name || 'Tournament'}
                </p>
              )}
              <p className="text-xs text-[#93A9C0] mt-4">Tap Anywhere To Wake Display</p>
            </div>
          </div>
        )}
      </div>

      {/* Read-Only Player Info Modal (with Quick Seat Service Request, NO unguarded Remove Player!) */}
      {selectedPlayer && (() => {
        const t = getLiveRemaining(selectedPlayer);
        const isTournPlayer = isTournamentSeat(selectedPlayer);
        const isPendingVerify = isPendingVerificationSeat(selectedPlayer);
        const pStatus = selectedPlayer.status || selectedPlayer.session_status || 'active';
        const color = isTournPlayer
          ? (isPendingVerify ? '#FCA5A5' : '#1054AE')
          : (isTexas ? getTimeColor(t, pStatus) : '#1054AE');
        return (
          <SatinDialog
            id="player-seat-info"
            open
            onDismiss={() => setSelectedPlayer(null)}
            label={`Seat ${selectedPlayer.seat_number} Player Information`}
            sheetClassName="bg-[#0A1829] border-2 border-[#445E77] rounded-2xl p-6 max-w-sm w-full space-y-4"
          >
              <div className="text-center">
                <div className="w-14 h-14 rounded-full mx-auto mb-2 flex items-center justify-center text-xl font-bold border-2"
                  style={{ background: `${color}20`, borderColor: color, color }}>
                  S{selectedPlayer.seat_number}
                </div>
                <h3 className="text-lg font-bold text-white">{selectedPlayer.player_name}</h3>
                {isTournPlayer ? (
                  <span
                    className="inline-block mt-1 px-2.5 py-0.5 rounded-full text-xs font-bold"
                    style={{
                      background: isPendingVerify ? 'rgba(239,68,68,0.18)' : 'rgba(16,84,174,0.2)',
                      color: isPendingVerify ? '#FCA5A5' : '#F2F7FF',
                    }}
                  >
                    {isPendingVerify ? 'Pending Verification' : 'Active'}
                  </span>
                ) : pStatus !== 'active' && (
                  <span className="inline-block mt-1 px-2.5 py-0.5 rounded-full bg-[#1054AE]/15 text-[#F2F7FF] text-xs font-bold">
                    {pStatus === 'meal_break' ? 'On Meal Break' : 'Timer Paused'}
                  </span>
                )}
              </div>

              <div className="rounded-xl p-4 text-center border" style={{ background: `${color}10`, borderColor: `${color}40` }}>
                <p className="text-xs text-[#BDD0E2] mb-1">
                  {isTournPlayer ? 'Chip Stack' : isTexas ? 'Time Remaining' : 'Playing For'}
                </p>
                <p className="text-3xl font-mono font-bold tabular-nums" style={{ color }}>
                  {isTournPlayer
                    ? (Number(selectedPlayer.current_chips) > 0 ? Number(selectedPlayer.current_chips).toLocaleString() : '--')
                    : isTexas
                      ? formatCountdown(t)
                      : formatElapsed(selectedPlayer.started_at, nowMs || Date.now())}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <SatinButton variant="primary"
                  type="button"
                  onClick={() => {
                    setServiceSeat(String(selectedPlayer.seat_number));
                    setServiceType('food');
                    setSelectedPlayer(null);
                    setServiceModalOpen(true);
                  }}
                  className="min-h-[44px] px-3 py-3 rounded-xl text-white text-sm font-semibold flex items-center justify-center gap-1.5"
                >
                  <UtensilsCrossed className="w-4 h-4" /> {copy.orderService}
                </SatinButton>
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => setSelectedPlayer(null)}
                  className="min-h-[44px] px-3 py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-sm font-semibold"
                >
                  {copy.close}
                </SatinButton>
              </div>
          </SatinDialog>
        );
      })()}

      {/* Table-Side Service & Runner Order Quick Drawer */}
      {serviceModalOpen && (
        <SatinDialog
          id="player-table-service-order"
          open
          onDismiss={() => setServiceModalOpen(false)}
          label="Table-Side Service And Runner Order"
          className="items-end sm:items-center justify-center p-0 sm:p-5"
          sheetClassName="bg-[#0A1829] border-2 border-[#445E77] rounded-t-2xl sm:rounded-2xl p-6 max-w-md w-full space-y-4 max-h-[90vh] overflow-y-auto"
        >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-white">Table-Side Service &amp; Runner Order</h3>
                <p className="text-xs text-[#9FB3C8]">Table {tableNumber} Quick Request</p>
              </div>
              <SatinButton variant="secondary" type="button" onClick={() => setServiceModalOpen(false)} aria-label="Close" className="min-h-[44px] px-2.5 py-2 rounded-lg text-[#BDD0E2]">
                <X className="w-5 h-5" />
              </SatinButton>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {[
                { key: 'food', label: 'Food & Drink', Icon: UtensilsCrossed },
                { key: 'chips', label: 'Chip Runner', Icon: Coins },
                { key: 'table_change', label: 'Brush / Table Change', Icon: ArrowLeftRight },
                { key: 'floor', label: 'Floor Ruling', Icon: Gavel },
              ].map(({ key, label, Icon }) => (
                <SatinButton variant={serviceType === key ? 'primary' : 'secondary'}
                  key={key}
                  type="button"
                  onClick={() => setServiceType(key)}
                  className={`min-h-[44px] py-3.5 px-3 rounded-xl border-2 flex flex-col items-center gap-1.5 text-xs font-bold text-center ${serviceType === key
                    ? 'border-[#1054AE] text-white'
                    : 'border-[#445E77] text-[#BDD0E2]'
                    }`}
                >
                  <Icon className="w-5 h-5 text-[#F2F7FF]" />
                  <span>{label}</span>
                </SatinButton>
              ))}
            </div>

            <div>
              <label className="text-xs font-semibold text-[#BDD0E2] block mb-1.5">Seat Number (Optional)</label>
              <div className="grid grid-cols-5 gap-1.5">
                {Array.from({ length: maxSeats }, (_, i) => String(i + 1)).map(s => (
                  <SatinButton variant={serviceSeat === s ? 'primary' : 'secondary'}
                    key={s}
                    type="button"
                    disabled={Boolean(lockedPlaqueSeat) && String(lockedPlaqueSeat) !== s}
                    onClick={() => { if (!lockedPlaqueSeat) setServiceSeat(serviceSeat === s ? '' : s); }}
                    className={`min-h-[44px] px-1.5 py-2 rounded-lg text-sm font-bold border ${serviceSeat === s
                      ? 'border-[#1054AE] text-white'
                      : 'border-[#445E77] text-[#BDD0E2]'
                      }`}
                  >
                    S{s}
                  </SatinButton>
                ))}
              </div>
            </div>

            {/* Optional Pay With Comps Toggle */}
            <SatinButton variant={payWithComps ? 'primary' : 'secondary'}
              type="button"
              role="switch"
              aria-checked={payWithComps}
              onClick={() => setPayWithComps(prev => !prev)}
              className={`min-h-[44px] w-full px-4 py-3 rounded-xl border flex items-center justify-between text-left ${
                payWithComps
                  ? 'border-[#1054AE] text-white'
                  : 'border-[#445E77] text-[#BDD0E2]'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <Sparkles className={`w-4 h-4 ${payWithComps ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`} />
                <div>
                  <p className="text-sm font-bold text-white">Pay With Comps</p>
                  <p className="text-xs text-[#9FB3C8]">Deduct Eligible Order From Comp Balance</p>
                </div>
              </div>
              <div className={`w-11 h-6 rounded-full p-0.5 transition-colors flex items-center ${
                payWithComps ? 'bg-[#0C55C0] justify-end' : 'bg-[#2A4560] justify-start'
              }`}>
                <div className="w-5 h-5 rounded-full bg-white" />
              </div>
            </SatinButton>

            <div>
              <label className="text-xs font-semibold text-[#BDD0E2] block mb-1">Quick Note (Optional)</label>
              <input
                type="text"
                aria-label="Service Request Quick Note"
                value={serviceNotes}
                onChange={e => setServiceNotes(e.target.value)}
                placeholder="Water, Coffee, Chip Amount, Or Seat Preference..."
                className="w-full px-4 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-white text-sm placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
              />
            </div>

            <SatinButton variant="primary"
              type="button"
              onClick={submitServiceRequest}
              disabled={serviceSending}
              className="min-h-[44px] w-full px-4 py-3.5 rounded-xl text-white text-base font-bold flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {serviceSending ? <Loader2 className="w-5 h-5 animate-spin" /> : <CheckCircle2 className="w-5 h-5" />}
              {copy.sendRequest}
            </SatinButton>
        </SatinDialog>
      )}

      {/* PIN-Gated Dealer Mode Switch / In-Place Pair Modal (zIndex 70: above revoked overlay zIndex 55) */}
      {pinModalOpen && (
        <SatinDialog
          id="player-pin-modal"
          open
          focusSheet
          onDismiss={() => setPinModalOpen(false)}
          label={pinPurpose === 'pair' ? 'Pair This Tablet' : 'Switch To Dealer Mode'}
          className="z-[70] bg-black/85 flex items-center justify-center p-5"
          sheetClassName="bg-[#0A1829] border-2 border-[#445E77] rounded-2xl p-6 max-w-xs w-full space-y-4"
          style={{ zIndex: 70 }}
        >
          <div data-testid="player-pin-modal" className="space-y-4">
            <div className="text-center">
              <Lock className="w-8 h-8 text-[#F2F7FF] mx-auto mb-2" />
              <h3 className="text-lg font-bold text-white">
                {pinPurpose === 'pair' ? 'Pair This Tablet' : 'Switch To Dealer Mode'}
              </h3>
              <p className="text-xs text-[#BDD0E2] mt-1">Enter Staff 4-Digit PIN</p>
            </div>

            <div className="flex justify-center gap-2">
              {[0, 1, 2, 3].map(i => (
                <div key={i} className={`w-10 h-12 rounded-xl border-2 flex items-center justify-center ${pinValue.length > i ? 'bg-[#0C55C0] border-[#1054AE]' : 'bg-[#040D18] border-[#445E77]'}`}>
                  {pinValue.length > i && <div className="w-3 h-3 rounded-full bg-white" />}
                </div>
              ))}
            </div>

            {pinError && (
              <p className="text-xs font-semibold text-[#EF4444] text-center">{pinError}</p>
            )}

            <div className="grid grid-cols-3 gap-2">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(d => (
                <SatinButton variant="secondary"
                  key={d}
                  type="button"
                  onClick={() => { if (pinValue.length < STAFF_PIN_ENTRY_MAX) { setPinValue(v => v + d); setPinError(''); } }}
                  className="min-h-[44px] px-3 py-3 rounded-xl border border-[#445E77] text-white text-xl font-bold"
                >
                  {d}
                </SatinButton>
              ))}
              <SatinButton variant="danger"
                type="button"
                onClick={() => { setPinValue(''); setPinError(''); }}
                className="min-h-[44px] px-2 py-3 rounded-xl border border-[#445E77] text-[#EF4444] text-xs font-bold"
              >
                Clear
              </SatinButton>
              <SatinButton variant="secondary"
                type="button"
                onClick={() => { if (pinValue.length < STAFF_PIN_ENTRY_MAX) { setPinValue(v => v + '0'); setPinError(''); } }}
                className="min-h-[44px] px-3 py-3 rounded-xl border border-[#445E77] text-white text-xl font-bold"
              >
                0
              </SatinButton>
              <SatinButton variant="secondary"
                type="button"
                aria-label="Backspace"
                onClick={() => { setPinValue(v => v.slice(0, -1)); setPinError(''); }}
                className="min-h-[44px] px-3 py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] flex items-center justify-center"
              >
                <Delete className="w-5 h-5" />
              </SatinButton>
            </div>

            <div className="flex gap-2">
              <SatinButton variant="secondary"
                type="button"
                onClick={() => setPinModalOpen(false)}
                className="min-h-[44px] flex-1 px-3 py-3 rounded-xl text-[#BDD0E2] text-sm font-semibold"
              >
                Cancel
              </SatinButton>
              <SatinButton variant="primary"
                type="button"
                onClick={handleVerifyDealerPin}
                disabled={pinBusy || pinValue.length !== STAFF_PIN_ENTRY_MAX}
                className="min-h-[44px] flex-1 px-3 py-3 rounded-xl text-white text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {pinBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Unlock
              </SatinButton>
            </div>
          </div>
        </SatinDialog>
      )}

      {!remoteRevoked && leaguesDrawerOpen && (
        <PlayerTableLeaguesDrawer
          venueId={effectiveVenueId}
          lang={tabletLang}
          onClose={() => setLeaguesDrawerOpen(false)}
        />
      )}
    </>
  );
}
