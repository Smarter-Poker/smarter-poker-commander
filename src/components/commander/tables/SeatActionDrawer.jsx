/**
 * SeatActionDrawer - Shared Table Captain Seat Management Drawer
 * Lazy-loaded via next/dynamic on /commander/tables and /commander/table/[id]
 * so First-Load JS budgets stay strictly compliant.
 *
 * Empty Seat: Seat From Waitlist, Hold Seat / Release Hold, Open Dealer View
 * Occupied Seat: Move Seat, Add Time (+30/+60/+120m), Pause/Resume, Meal Break,
 *                Missed Blinds, Request Table Change, Confirmed Unseat
 */
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useRouter } from 'next/router';
import {
  X, UserPlus, ArrowRightLeft, Clock, Pause, Play, Utensils,
  AlertTriangle, Lock, Unlock, UserMinus, ExternalLink, Loader2, Check, Zap, QrCode, Camera, RefreshCw
} from 'lucide-react';
import { commanderFetch, commanderFetchJSON } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { playSuccess } from '../../../lib/commander/soundEngine';
import { HARDWARE_SCAN_EVENT, classifyHardwareScan, isMemberCardScan } from '../../../lib/commander/hardwareWedge';
import { parseCardPayload } from '../../../lib/commander/nfcReader';
import { SatinButton, SatinDialog } from '../shared/Satin';

export function extractApiError(json, fallback = 'Action Failed. Please Try Again.') {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export function normalizeStakes(stakes) {
  return String(stakes || '').replace(/[\s$]/g, '').toLowerCase();
}

function formatTimer(seconds) {
  if (seconds == null || Number.isNaN(seconds)) return null;
  const clamped = Math.max(0, Math.floor(seconds));
  if (clamped <= 0) return 'EXPIRED';
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatWaitTime(entry, referenceNowMs) {
  if (!entry) return 'Just Added';
  const explicitMins = entry.wait_minutes ?? entry.wait_time_minutes;
  let mins = null;
  if (explicitMins != null && Number.isFinite(Number(explicitMins))) {
    mins = Math.max(0, Math.floor(Number(explicitMins)));
  } else if (entry.created_at && referenceNowMs) {
    const createdMs = new Date(entry.created_at).getTime();
    if (Number.isFinite(createdMs)) {
      mins = Math.max(0, Math.floor((referenceNowMs - createdMs) / 60000));
    }
  }
  if (mins == null || mins < 1) return 'Just Added';
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hrs > 0) return `${hrs}h ${String(rem).padStart(2, '0')}m Wait`;
  return `${mins}m Wait`;
}

export default function SeatActionDrawer({
  open,
  onClose,
  table: tableProp,
  tableId,
  tables,
  sessions,
  getGameForTable,
  game: gameProp,
  seatNumber,
  session: sessionProp,
  heldInfo: heldInfoProp,
  occupiedSeatNumbers: occupiedSeatNumbersProp,
  waitlist: externalWaitlist,
  venueId,
  onActionComplete,
  onError,
  requestConfirm,
}) {
  const table = tableProp || (tableId && Array.isArray(tables) ? tables.find((t) => t.id === tableId) || null : null);
  const game = gameProp !== undefined ? gameProp : (table && typeof getGameForTable === 'function' ? getGameForTable(table) : null);
  const tableSessions = table && sessions && typeof sessions === 'object' ? (sessions[table.table_number] || []) : [];
  const heldMap = (table?.features && typeof table.features.held_seats === 'object' && table.features.held_seats) || {};
  const session = sessionProp !== undefined
    ? sessionProp
    : (table && seatNumber != null
      ? (tableSessions.find((s) => Number(s.seat_number) === Number(seatNumber))
        || (table.seats || []).find((s) => Number(s.seat_number) === Number(seatNumber) && s.status === 'occupied')
        || null)
      : null);
  const heldInfo = heldInfoProp !== undefined ? heldInfoProp : (seatNumber != null ? heldMap[String(seatNumber)] || null : null);
  const occupiedSeatNumbers = occupiedSeatNumbersProp !== undefined
    ? occupiedSeatNumbersProp
    : (table
      ? [...new Set([
        ...tableSessions.map((s) => Number(s.seat_number)),
        ...(table.seats || []).filter((s) => s.status === 'occupied').map((s) => Number(s.seat_number)),
      ].filter(Boolean))]
      : []);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [seatingId, setSeatingId] = useState(null);
  const [openedAt, setOpenedAt] = useState(null);
  const [localWaitlist, setLocalWaitlist] = useState([]);
  const [loadingWaitlist, setLoadingWaitlist] = useState(false);
  const [showAllWaitlist, setShowAllWaitlist] = useState(false);
  const [showMoveSeats, setShowMoveSeats] = useState(false);
  const [confirmUnseatInline, setConfirmUnseatInline] = useState(false);
  const [holdName, setHoldName] = useState('');
  const [holdMinutes, setHoldMinutes] = useState(10);
  const [qrInput, setQrInput] = useState('');
  const [qrScanning, setQrScanning] = useState(false);
  const [qrCameraFacing, setQrCameraFacing] = useState('environment');
  const [qrTransferPrompt, setQrTransferPrompt] = useState(null);
  const qrVideoRef = useRef(null);
  const qrStreamRef = useRef(null);
  const qrTimerRef = useRef(null);
  const qrDecoderRef = useRef(null);
  const handleSeatByQrRef = useRef(null);
  const lastAutoQrRef = useRef('');
  const [matchingTableChanges, setMatchingTableChanges] = useState([]);
  const [completingTcId, setCompletingTcId] = useState(null);

  const tableNum = table?.table_number ?? table?.number ?? null;
  const maxSeats = table?.max_seats || game?.max_players || 9;
  const tableGameType = (game?.game_type || table?.game_type || '').toUpperCase();
  const tableStakes = game?.stakes || table?.stakes || '';
  const isTournament = (table?.mode || table?.table_purpose) === 'tournament' || Boolean(session?.is_tournament);
  const isOccupied = Boolean(session);
  const sessionId = session?.session_id || session?.id || null;
  // A seat row from the tables API (desk-seated player, no time-billing
  // session) reads status 'occupied'; its away state is away_status.
  const isUntimedSeat = Boolean(session?.is_untimed_seat || (session && !session.session_id && session.status === 'occupied'));
  const sessionStatus = isUntimedSeat
    ? (session?.away_status || (session?.session_status && session.session_status !== 'occupied' ? session.session_status : 'active'))
    : (session?.session_status || session?.status || 'active');

  // Reset inline toggles when seat changes
  useEffect(() => {
    setShowMoveSeats(false);
    setConfirmUnseatInline(false);
    setShowAllWaitlist(false);
    setHoldName('');
    setHoldMinutes(10);
    setSeatingId(null);
    setMatchingTableChanges([]);
    setCompletingTcId(null);
    setQrTransferPrompt(null);
    if (open) {
      setOpenedAt(Date.now());
    }
  }, [open, seatNumber, table?.id]);

  // Fetch matching Table-Change Seat-Preference requests when opening an empty seat
  useEffect(() => {
    if (!open || isOccupied || !venueId || tableNum == null || seatNumber == null) {
      setMatchingTableChanges([]);
      return undefined;
    }
    const controller = new AbortController();
    commanderFetchJSON(
      `/api/commander/waitlist/table-changes?venue_id=${encodeURIComponent(venueId)}&table_number=${encodeURIComponent(tableNum)}&seat_number=${encodeURIComponent(seatNumber)}&max_seats=${encodeURIComponent(maxSeats)}`,
      { signal: controller.signal }
    )
      .then((json) => {
        if (!json || json.success === false) return;
        const d = apiData(json);
        setMatchingTableChanges(asArray(d.matches));
      })
      .catch(() => { /* ignore abort/network */ });
    return () => controller.abort();
  }, [open, isOccupied, venueId, tableNum, seatNumber, maxSeats]);

  // Fetch waitlist on demand when opening an empty seat without external waitlist
  useEffect(() => {
    if (!open || isOccupied || !venueId) return;
    if (Array.isArray(externalWaitlist)) {
      setLocalWaitlist(externalWaitlist);
      return;
    }
    const controller = new AbortController();
    setLoadingWaitlist(true);
    commanderFetchJSON(`/api/commander/waitlist?venue_id=${venueId}`, { signal: controller.signal })
      .then((json) => {
        const directArr = asArray(json?.data);
        const arr = directArr.length > 0 ? directArr : asArray(apiData(json).waitlist);
        setLocalWaitlist(arr.filter((w) => ['waiting', 'called'].includes(w.status)));
      })
      .catch(() => { /* ignore abort/network */ })
      .finally(() => setLoadingWaitlist(false));
    return () => controller.abort();
  }, [open, isOccupied, venueId, externalWaitlist]);

  const effectiveWaitlist = Array.isArray(externalWaitlist) ? externalWaitlist : localWaitlist;

  const { matchingWaitlist, otherWaitlist } = useMemo(() => {
    const active = (Array.isArray(effectiveWaitlist) ? effectiveWaitlist : [])
      .filter((w) => ['waiting', 'called'].includes(w.status))
      .slice()
      .sort((a, b) => {
        const aCalled = a.status === 'called' ? 0 : 1;
        const bCalled = b.status === 'called' ? 0 : 1;
        if (aCalled !== bCalled) return aCalled - bCalled;
        const aPos = Number.isFinite(Number(a.position)) ? Number(a.position) : Number.MAX_SAFE_INTEGER;
        const bPos = Number.isFinite(Number(b.position)) ? Number(b.position) : Number.MAX_SAFE_INTEGER;
        if (aPos !== bPos) return aPos - bPos;
        const aTime = a.created_at ? new Date(a.created_at).getTime() : 0;
        const bTime = b.created_at ? new Date(b.created_at).getTime() : 0;
        return aTime - bTime;
      });
    const normTableGame = tableGameType.toLowerCase();
    const normTableStakes = normalizeStakes(tableStakes);
    const matching = [];
    const other = [];
    for (const w of active) {
      const wGame = String(w.game_type || '').toLowerCase();
      const wStakes = normalizeStakes(w.stakes);
      const gameMatches = !normTableGame || wGame === normTableGame;
      const stakesMatches = !normTableStakes || !wStakes || wStakes === normTableStakes;
      if (gameMatches && stakesMatches) matching.push(w);
      else other.push(w);
    }
    return { matchingWaitlist: matching, otherWaitlist: other };
  }, [effectiveWaitlist, tableGameType, tableStakes]);

  const emptySeats = useMemo(() => {
    const occupiedSet = new Set(occupiedSeatNumbers.map((n) => Number(n)));
    const list = [];
    for (let s = 1; s <= maxSeats; s++) {
      if (!occupiedSet.has(s) && s !== Number(seatNumber)) list.push(s);
    }
    return list;
  }, [occupiedSeatNumbers, maxSeats, seatNumber]);

  const emitSuccess = useCallback((msg, entities = ['tables']) => {
    entities.forEach((ent) => broadcastChange(ent));
    if (onActionComplete) onActionComplete(msg);
  }, [onActionComplete]);

  const emitError = useCallback((msg) => {
    if (onError) onError(msg);
  }, [onError]);

  const qrCameraSessionRef = useRef(0);
  const drawerMountedRef = useRef(true);
  const drawerOpenRef = useRef(open);
  drawerOpenRef.current = open;
  useEffect(() => {
    drawerMountedRef.current = true;
    return () => {
      drawerMountedRef.current = false;
      qrCameraSessionRef.current += 1;
    };
  }, []);

  const stopQrCamera = useCallback(() => {
    qrCameraSessionRef.current += 1;
    if (qrTimerRef.current) {
      clearTimeout(qrTimerRef.current);
      qrTimerRef.current = null;
    }
    if (qrStreamRef.current) {
      qrStreamRef.current.getTracks().forEach((t) => t.stop());
      qrStreamRef.current = null;
    }
    if (qrVideoRef.current) {
      qrVideoRef.current.srcObject = null;
    }
    setQrScanning(false);
  }, []);

  const handleSeatByQr = useCallback(async (rawCode, { moveExisting = false } = {}) => {
    const code = parseCardPayload(rawCode) || String(rawCode || '').trim();
    if (!code || tableNum == null) return;
    stopQrCamera();
    setBusy(true);
    setQrTransferPrompt(null);
    try {
      const res = await commanderFetch('/api/commander/dealer/player-scan-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qr_code: code,
          table_number: table?.table_number ?? tableNum,
          seat_number: seatNumber,
          ...(venueId ? { venue_id: venueId } : {}),
          ...(moveExisting ? { move_existing: true } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 400 && json?.error_code === 'ALREADY_SEATED') {
        setQrTransferPrompt({
          qrCode: code,
          playerName: json.member_name || 'Player',
          fromTable: json.current_table_number || null,
          fromSeat: json.current_seat_number || null,
        });
        return;
      }
      if (res.status === 409 && (json?.code === 'ALREADY_SEATED_OTHER_TABLE' || json?.error?.code === 'ALREADY_SEATED_OTHER_TABLE')) {
        const pName = json?.member_name || 'Player';
        const tbl = json?.current_table_number;
        const st = json?.current_seat_number;
        emitError(
          tbl
            ? `Wrong Tournament Table: ${pName} Is Assigned To Table ${tbl}${st ? `, Seat ${st}` : ''}.`
            : extractApiError(json, 'Player Is Assigned To Another Tournament Table')
        );
        return;
      }
      if (!res.ok || json.success === false) {
        emitError(extractApiError(json, 'Could Not Seat Player From QR Code'));
        return;
      }
      const d = apiData(json);
      setQrInput('');
      playSuccess();
      const msg = d.moved
        ? `Moved ${d.player_name || 'Player'} From Table ${d.from_table} Seat ${d.from_seat} To Table ${tableNum} Seat ${d.seat_number || seatNumber}`
        : `Seated ${d.player_name || 'Player'} At Table ${tableNum} Seat ${d.seat_number || seatNumber}`;
      emitSuccess(msg, ['tables', 'waitlist', 'games', 'members']);
      onClose();
    } catch {
      emitError('Network Error Seating Player');
    } finally {
      setBusy(false);
    }
  }, [tableNum, table?.table_number, seatNumber, venueId, stopQrCamera, onClose, emitError, emitSuccess]);
  handleSeatByQrRef.current = handleSeatByQr;

  const scheduleQrDetect = useCallback(() => {
    if (!qrStreamRef.current) return;
    if (qrTimerRef.current) {
      clearTimeout(qrTimerRef.current);
      qrTimerRef.current = null;
    }
    const activeSession = qrCameraSessionRef.current;
    qrTimerRef.current = setTimeout(async () => {
      if (!qrStreamRef.current || !drawerMountedRef.current || !drawerOpenRef.current || qrCameraSessionRef.current !== activeSession) return;
      const el = qrVideoRef.current;
      if (!el || el.readyState < 2 || typeof qrDecoderRef.current !== 'function') {
        scheduleQrDetect();
        return;
      }
      try {
        const decoded = await qrDecoderRef.current(el);
        if (!qrStreamRef.current || !drawerMountedRef.current || !drawerOpenRef.current || qrCameraSessionRef.current !== activeSession) return;
        if (decoded?.ok && decoded.value) {
          await handleSeatByQrRef.current?.(decoded.value);
          return;
        }
      } catch { /* keep scanning */ }
      if (qrStreamRef.current && drawerMountedRef.current && drawerOpenRef.current && qrCameraSessionRef.current === activeSession) {
        scheduleQrDetect();
      }
    }, 150);
  }, []);

  const startQrCamera = useCallback(async (preferredFacing) => {
    const facing = preferredFacing || qrCameraFacing;
    const sessionId = ++qrCameraSessionRef.current;
    stopQrCamera();
    qrCameraSessionRef.current = sessionId;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      emitError('Camera Unavailable On This Device. Scan With Reader Or Enter Card Code.');
      return;
    }
    try {
      let stream = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 } },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 } },
        });
      }
      if (!drawerMountedRef.current || !drawerOpenRef.current || qrCameraSessionRef.current !== sessionId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const [{ ensureQrFallbackInstalled }, { decodeQrFromSource }] = await Promise.all([
        import('../../../lib/commander/registerQrFallback'),
        import('../../../lib/commander/qrDecode'),
      ]);
      if (!drawerMountedRef.current || !drawerOpenRef.current || qrCameraSessionRef.current !== sessionId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      ensureQrFallbackInstalled();
      qrDecoderRef.current = decodeQrFromSource;
      qrStreamRef.current = stream;
      setQrScanning(true);
    } catch {
      if (qrCameraSessionRef.current === sessionId) {
        stopQrCamera();
        emitError('Camera Access Denied. Scan With Reader Or Enter Card Code.');
      }
    }
  }, [qrCameraFacing, stopQrCamera, emitError]);

  useEffect(() => {
    if (!qrScanning || !qrStreamRef.current || !qrVideoRef.current) return undefined;
    let cancelled = false;
    const el = qrVideoRef.current;
    el.srcObject = qrStreamRef.current;
    el.play().catch(() => {}).finally(() => {
      if (!cancelled && qrStreamRef.current) scheduleQrDetect();
    });
    return () => { cancelled = true; };
  }, [qrScanning, scheduleQrDetect]);

  useEffect(() => {
    if (!open) stopQrCamera();
    return () => stopQrCamera();
  }, [open, stopQrCamera]);

  // Auto-seat when a Bluetooth/USB scanner without Enter suffix types a structured QR code
  useEffect(() => {
    if (!open || session || busy) return undefined;
    const trimmed = qrInput.trim();
    if (!trimmed) {
      lastAutoQrRef.current = '';
      return undefined;
    }
    if (trimmed === lastAutoQrRef.current) return undefined;
    const parsed = classifyHardwareScan(trimmed);
    if (parsed.kind !== 'member_card' || !parsed.code) return undefined;
    const t = setTimeout(() => {
      lastAutoQrRef.current = trimmed;
      handleSeatByQrRef.current?.(parsed.code);
    }, 260);
    return () => clearTimeout(t);
  }, [open, session, busy, qrInput]);

  // Hardware Bluetooth/USB QR wedge support when SeatActionDrawer is open on an empty seat
  useEffect(() => {
    if (!open || session) return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      handleSeatByQrRef.current?.(code);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [open, session]);

  if (!open || !table || !seatNumber) return null;

  // Helper to update table.features.held_seats
  const updateHeldSeats = async (nextHeldMap, successMsg) => {
    setBusy(true);
    try {
      const nextFeatures = { ...(table.features && typeof table.features === 'object' ? table.features : {}), held_seats: nextHeldMap };
      const res = await commanderFetch(`/api/commander/tables/${table.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ features: nextFeatures }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        emitError(extractApiError(json, 'Failed To Update Seat Hold'));
        return false;
      }
      emitSuccess(successMsg, ['tables']);
      onClose();
      return true;
    } catch {
      emitError('Network Error Updating Seat Hold');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleHoldSeat = async (e) => {
    e.preventDefault();
    const label = holdName.trim() || 'Reserved Player';
    const currentHeld = (table.features && typeof table.features.held_seats === 'object' && table.features.held_seats) || {};
    const expiresAt = new Date(Date.now() + holdMinutes * 60000).toISOString();
    await updateHeldSeats(
      {
        ...currentHeld,
        [String(seatNumber)]: {
          player_name: label,
          held_at: new Date().toISOString(),
          expires_at: expiresAt,
          minutes: holdMinutes,
        },
      },
      `Seat ${seatNumber} Held For ${label}`
    );
  };

  const handleReleaseHold = async () => {
    const currentHeld = { ...((table.features && table.features.held_seats) || {}) };
    delete currentHeld[String(seatNumber)];
    await updateHeldSeats(currentHeld, `Released Hold On Seat ${seatNumber}`);
  };

  const handleSeatFromWaitlist = async (entry, { moveExisting = false } = {}) => {
    if (!entry?.id || tableNum == null) return;
    setBusy(true);
    setSeatingId(entry.id);
    try {
      const res = await commanderFetch('/api/commander/waitlist/seat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          waitlist_id: entry.id,
          table_number: table?.table_number ?? tableNum,
          table_id: table?.id,
          seat_number: seatNumber,
          clear_other_lists: true,
          ...(moveExisting ? { move_existing: true } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 409 && json?.error?.code === 'PLAYER_ALREADY_SEATED' && json.error.table_number
        && !moveExisting && typeof requestConfirm === 'function') {
        // One player, one seat (QA wave 2 A13): offer the move instead.
        requestConfirm(
          `${extractApiError(json, 'Player Is Already Seated')}. Move Them To Table ${tableNum} Seat ${seatNumber}?`,
          () => handleSeatFromWaitlist(entry, { moveExisting: true }),
          { confirmLabel: 'Move Player', cancelLabel: 'Cancel', variant: 'info' }
        );
        return;
      }
      if (!res.ok || json.success === false) {
        emitError(extractApiError(json, 'Failed To Seat Player From Waitlist'));
        return;
      }
      // Clear any hold on this seat (non-blocking)
      if (heldInfo && table.id) {
        const currentHeld = { ...((table.features && table.features.held_seats) || {}) };
        delete currentHeld[String(seatNumber)];
        commanderFetch(`/api/commander/tables/${table.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            features: { ...(table.features || {}), held_seats: currentHeld },
          }),
        }).catch(() => {});
      }
      playSuccess();
      emitSuccess(`Seated ${entry.player_name || 'Player'} At Table ${tableNum} Seat ${seatNumber}`, ['tables', 'waitlist', 'games']);
      onClose();
    } catch {
      emitError('Network Error Seating Player');
    } finally {
      setBusy(false);
      setSeatingId(null);
    }
  };

  const handleSessionAction = async (action, extra = {}, successMsg = 'Seat Updated') => {
    if (tableNum == null) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/dealer/session-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          table_number: tableNum,
          seat_number: seatNumber,
          venue_id: venueId,
          action,
          ...extra,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        emitError(extractApiError(json, 'Failed To Perform Seat Action'));
        return;
      }
      emitSuccess(successMsg, ['tables', 'games']);
      onClose();
    } catch {
      emitError('Network Error Updating Seat');
    } finally {
      setBusy(false);
    }
  };

  const handleAddTime = async (minutes) => {
    setBusy(true);
    try {
      let res;
      if (sessionId && sessionStatus === 'active') {
        res = await commanderFetch(`/api/commander/dealer/sessions/${sessionId}/add-time`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ minutes }),
        });
      } else {
        res = await commanderFetch('/api/commander/dealer/session-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            table_number: tableNum,
            seat_number: seatNumber,
            venue_id: venueId,
            action: 'add_time',
            minutes,
          }),
        });
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        emitError(extractApiError(json, 'Failed To Add Time'));
        return;
      }
      emitSuccess(`Added ${minutes} Minutes To ${session?.player_name || `Seat ${seatNumber}`}`, ['tables']);
      onClose();
    } catch {
      emitError('Network Error Adding Time');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestTableChange = async () => {
    if (!venueId || !session?.player_name) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          player_name: session.player_name,
          game_type: tableGameType || 'NLH',
          stakes: tableStakes || '$1/$3',
          signup_method: 'table_change',
          notes: `[TC:T${tableNum} S${seatNumber}] Table Change From Table ${tableNum} Seat ${seatNumber}`,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        emitError(extractApiError(json, 'Failed To Request Table Change'));
        return;
      }
      // Also record on the Table-Change Seat-Preference Board (non-blocking)
      commanderFetch('/api/commander/waitlist/table-changes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'add',
          player_name: session.player_name,
          from_table: tableNum,
          from_seat: seatNumber,
          target_table: 'any',
          seat_preference: 'any',
          game_type: tableGameType || 'NLH',
          stakes: tableStakes || '$1/$3',
        }),
      }).catch(() => {});
      emitSuccess(`Added ${session.player_name} To Table Change Queue`, ['waitlist', 'settings']);
      onClose();
    } catch {
      emitError('Network Error Requesting Table Change');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteTableChange = async (tcReq) => {
    if (!tcReq?.id || !venueId) return;
    setBusy(true);
    setCompletingTcId(tcReq.id);
    try {
      const res = await commanderFetch('/api/commander/waitlist/table-changes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'complete',
          id: tcReq.id,
          seated_table: tableNum,
          seated_seat: seatNumber,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        emitError(extractApiError(json, 'Failed To Complete Table Change'));
        return;
      }
      playSuccess();
      setMatchingTableChanges((prev) => prev.filter((item) => item.id !== tcReq.id));
      emitSuccess(
        `Completed Table Change For ${tcReq.player_name || 'Player'} To Table ${tableNum} Seat ${seatNumber}`,
        ['tables', 'waitlist', 'settings']
      );
      onClose();
    } catch {
      emitError('Network Error Completing Table Change');
    } finally {
      setBusy(false);
      setCompletingTcId(null);
    }
  };

  const executeUnseat = async () => {
    setBusy(true);
    try {
      let succeeded = false;
      let lastError = 'Failed To Unseat Player';

      // Primary path: end active session via session_id || id
      if (sessionId && sessionStatus === 'active') {
        const res = await commanderFetch(`/api/commander/dealer/sessions/${sessionId}/end`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'removed' }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.success !== false) {
          succeeded = true;
        } else {
          lastError = extractApiError(json, lastError);
        }
      }

      // Fallback path for paused/meal_break sessions or table-seat-only rows
      if (!succeeded && tableNum != null) {
        const res = await commanderFetch('/api/commander/dealer/player-unseat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: sessionId || undefined,
            table_number: tableNum,
            seat_number: seatNumber,
            venue_id: venueId,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.success !== false) {
          succeeded = true;
        } else {
          lastError = extractApiError(json, lastError);
        }
      }

      if (!succeeded) {
        emitError(lastError);
        return;
      }

      emitSuccess(`Unseated ${session?.player_name || `Seat ${seatNumber}`}`, ['tables', 'games']);
      onClose();
    } catch {
      emitError('Network Error Unseating Player');
    } finally {
      setBusy(false);
      setConfirmUnseatInline(false);
    }
  };

  const handleUnseatClick = () => {
    const label = session?.player_name || `Seat ${seatNumber}`;
    if (typeof requestConfirm === 'function') {
      requestConfirm(
        `Unseat ${label} From Table ${tableNum} Seat ${seatNumber}?`,
        executeUnseat,
        { confirmLabel: 'Unseat Player', variant: 'danger' }
      );
    } else {
      setConfirmUnseatInline(true);
    }
  };

  const displayList = showAllWaitlist ? [...matchingWaitlist, ...otherWaitlist] : matchingWaitlist;
  const quickSeatList = matchingWaitlist.slice(0, 3);
  const remainingWaitlist = showAllWaitlist
    ? [...matchingWaitlist.slice(3), ...otherWaitlist]
    : matchingWaitlist.slice(3);
  const timerLabel = session?.time_remaining != null && !isTournament ? formatTimer(session.time_remaining) : null;

  return (
    <SatinDialog
      id="tables-seat-action-drawer"
      open={open}
      onDismiss={onClose}
      label={`Table ${tableNum} Seat ${seatNumber} Actions`}
      className="!items-end !justify-center !p-3 !z-[120]"
      sheetClassName="!w-full !max-w-[480px] !max-h-[86vh] !overflow-y-auto !rounded-2xl !p-[18px]"
      style={{
        color: '#F2F7FF', fontFamily: 'Inter, sans-serif',
      }}
    >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
              Table {tableNum ?? '--'} · Seat {seatNumber}
            </div>
            <div style={{ fontSize: 12, color: '#BDD0E2', marginTop: 2 }}>
              {isOccupied
                ? `${session.player_name || 'Seated Player'}${timerLabel ? ` · ${timerLabel}` : ''}`
                : heldInfo
                  ? `Held For ${heldInfo.player_name || 'Player'}`
                  : `Open Seat · ${tableGameType || 'Cash'} ${tableStakes}`.trim()}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Seat Drawer"
            style={{
              width: 44, height: 44, borderRadius: 10,
              background: '#132A42', border: '1px solid #2A4560',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer', color: '#BDD0E2',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* OCCUPIED SEAT ACTIONS */}
        {isOccupied ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Status badges */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <span style={{
                padding: '4px 10px', borderRadius: 999, fontSize: 12, fontWeight: 700,
                background: sessionStatus === 'active' ? 'rgba(16, 84, 174,0.18)' : 'rgba(16, 84, 174,0.18)',
                color: sessionStatus === 'active' ? '#F2F7FF' : '#F2F7FF',
                border: `1px solid ${sessionStatus === 'active' ? '#1054AE50' : '#1054AE50'}`,
              }}>
                {sessionStatus === 'meal_break' ? 'Meal Break' : sessionStatus === 'paused' ? 'Paused' : 'Active'}
              </span>
              {(session.missed_blinds || 0) > 0 && (
                <span style={{
                  padding: '4px 10px', borderRadius: 999, fontSize: 12, fontWeight: 700,
                  background: 'rgba(239,68,68,0.18)', color: '#EF4444', border: '1px solid #EF444450',
                }}>
                  Missed Blinds: {session.missed_blinds}
                </span>
              )}
              {isTournament && (
                <span style={{
                  padding: '4px 10px', borderRadius: 999, fontSize: 12, fontWeight: 700,
                  background: 'rgba(16, 84, 174,0.18)', color: '#F2F7FF', border: '1px solid #1054AE50',
                }}>
                  Tournament Seat
                </span>
              )}
            </div>

            {/* Add Time (time-billed seats only; a desk-seated player has no clock) */}
            {!isTournament && !isUntimedSeat && (
              <div style={{ background: '#040D18', border: '1px solid #2A4560', borderRadius: 12, padding: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#9FB3C8', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Clock size={13} color="#F2F7FF" /> Add Time
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  {[30, 60, 120].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      disabled={busy}
                      onClick={() => handleAddTime(mins)}
                      style={{
                        flex: 1, minHeight: 44, borderRadius: 8,
                        background: '#132A42', border: '1px solid #2A4560',
                        color: '#F2F7FF', fontWeight: 700, fontSize: 13,
                        cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? 0.5 : 1,
                      }}
                    >
                      +{mins}m
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Pause / Meal Break / Missed Blinds */}
            {!isTournament && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {sessionStatus === 'active' ? (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleSessionAction('pause', {}, `Paused Timer For ${session.player_name || `Seat ${seatNumber}`}`)}
                      style={actionBtn('#132A42', '#1054AE', '#1054AE40', busy)}
                    >
                      <Pause size={15} /> Pause Timer
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleSessionAction('meal_break', {}, `Started Meal Break For ${session.player_name || `Seat ${seatNumber}`}`)}
                      style={actionBtn('#132A42', '#1054AE', '#1054AE40', busy)}
                    >
                      <Utensils size={15} /> Meal Break
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    data-focus="seat-hold"
                    disabled={busy}
                    onClick={() => handleSessionAction('resume', {}, `Resumed Timer For ${session.player_name || `Seat ${seatNumber}`}`)}
                    style={{ ...actionBtn('rgba(16, 84, 174,0.18)', '#F2F7FF', '#1054AE50', busy), gridColumn: '1 / -1' }}
                  >
                    <Play size={15} /> Resume Timer
                  </button>
                )}

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleSessionAction('missed_blinds', {}, `Added Missed Blind For ${session.player_name || `Seat ${seatNumber}`}`)}
                  style={actionBtn('#132A42', '#F2F7FF', '#2A4560', busy)}
                >
                  <AlertTriangle size={15} color="#F2F7FF" /> Missed Blind (+1)
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRequestTableChange}
                  style={actionBtn('#132A42', '#F2F7FF', '#2A4560', busy)}
                >
                  <ArrowRightLeft size={15} color="#F2F7FF" /> Table Change
                </button>
              </div>
            )}

            {/* Move Seat */}
            <div style={{ background: '#040D18', border: '1px solid #2A4560', borderRadius: 12, padding: 12 }}>
              <button
                type="button"
                disabled={busy || emptySeats.length === 0}
                onClick={() => setShowMoveSeats((v) => !v)}
                style={{
                  width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  background: 'none', border: 'none', color: '#F2F7FF', fontSize: 13, fontWeight: 700,
                  cursor: emptySeats.length === 0 ? 'not-allowed' : 'pointer', padding: 0,
                  opacity: emptySeats.length === 0 ? 0.5 : 1,
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <ArrowRightLeft size={15} color="#F2F7FF" /> Move To Another Seat
                </span>
                <span style={{ fontSize: 12, color: '#9FB3C8' }}>
                  {emptySeats.length === 0 ? 'Table Full' : `${emptySeats.length} Open`}
                </span>
              </button>
              {showMoveSeats && emptySeats.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                  {emptySeats.map((targetSeat) => (
                    <button
                      key={targetSeat}
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        handleSessionAction(
                          'move',
                          { target_seat: targetSeat },
                          `Moved ${session.player_name || 'Player'} To Seat ${targetSeat}`
                        )
                      }
                      style={{
                        minWidth: 56, minHeight: 44, padding: '0 10px', borderRadius: 8,
                        background: '#0C55C0', border: '1px solid #1054AE',
                        color: '#fff', fontWeight: 700, fontSize: 13, cursor: 'pointer',
                      }}
                    >
                      Seat {targetSeat}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Confirmed Unseat */}
            {!confirmUnseatInline ? (
              <button
                type="button"
                data-focus="end-session"
                disabled={busy}
                onClick={handleUnseatClick}
                style={actionBtn('rgba(239,68,68,0.14)', '#EF4444', '#EF444450', busy)}
              >
                <UserMinus size={16} /> Unseat Player
              </button>
            ) : (
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmUnseatInline(false)}
                  style={{ ...actionBtn('#132A42', '#BDD0E2', '#2A4560', busy), flex: 1 }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={executeUnseat}
                  style={{ ...actionBtn('#EF4444', '#fff', '#EF4444', busy), flex: 2 }}
                >
                  {busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
                  Confirm Unseat
                </button>
              </div>
            )}
          </div>
        ) : (
          /* EMPTY SEAT ACTIONS */
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Existing Hold Banner */}
            {heldInfo && (
              <div style={{
                background: 'rgba(16, 84, 174,0.12)', border: '1px solid #1054AE50',
                borderRadius: 12, padding: 12,
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
              }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Lock size={14} /> Held For {heldInfo.player_name || 'Player'}
                  </div>
                  <div style={{ fontSize: 12, color: '#BDD0E2', marginTop: 2 }}>
                    Seat {seatNumber} Reserved
                  </div>
                </div>
                <button
                  type="button"
                  data-focus="seat-hold"
                  disabled={busy}
                  onClick={handleReleaseHold}
                  style={{
                    minHeight: 40, padding: '0 12px', borderRadius: 8,
                    background: '#132A42', border: '1px solid #1054AE60',
                    color: '#F2F7FF', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                    display: 'flex', alignItems: 'center', gap: 5,
                  }}
                >
                  <Unlock size={13} /> Release Hold
                </button>
              </div>
            )}

            {/* Pre-Waitlist Priority Table Change Match Banner */}
            {matchingTableChanges.length > 0 && (
              <div
                role="status"
                aria-label="Priority Table Change Match"
                style={{
                  background: 'rgba(16, 84, 174, 0.14)',
                  border: '2px solid #1054AE',
                  borderRadius: 12,
                  padding: 12,
                  boxShadow: 'var(--sd-panel-depth), 0 0 20px rgba(16, 84, 174, 0.25)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                  <span
                    className="animate-pulse"
                    style={{
                      fontSize: 13, fontWeight: 800, color: '#F2F7FF',
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                    }}
                  >
                    <ArrowRightLeft size={15} color="#F2F7FF" /> Priority Table Change Match
                  </span>
                  <span style={{
                    padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 800,
                    background: '#1054AE', color: '#FFFFFF',
                  }}>
                    Ahead Of Waitlist
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {matchingTableChanges.slice(0, 3).map((tc, idx) => {
                    const isCompleting = busy && completingTcId === tc.id;
                    const prefRaw = String(tc.seat_preference || 'any').toLowerCase();
                    const prefLabel = prefRaw === 'end_seats'
                      ? 'End Seats'
                      : prefRaw === 'middle'
                        ? 'Middle Seats'
                        : prefRaw === 'any'
                          ? 'Any Seat'
                          : `Seat ${prefRaw}`;
                    const originLabel = tc.from_table
                      ? `From Table ${tc.from_table}${tc.from_seat ? ` Seat ${tc.from_seat}` : ''}`
                      : 'Seated Mover';
                    return (
                      <div
                        key={tc.id}
                        style={{
                          padding: '9px 10px', borderRadius: 9,
                          background: '#0A1829', border: '1px solid #1054AE70',
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 14, fontWeight: 800, color: '#F2F7FF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            #{idx + 1} {tc.player_name}
                          </div>
                          <div style={{ fontSize: 12, color: '#F2F7FF', marginTop: 2 }}>
                            {originLabel} · {prefLabel}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleCompleteTableChange(tc)}
                          style={{
                            minHeight: 40, padding: '0 12px', borderRadius: 8,
                            background: '#1054AE', border: '1px solid #1054AE',
                            color: '#040D18', fontSize: 12, fontWeight: 800,
                            cursor: busy ? 'not-allowed' : 'pointer',
                            opacity: busy ? 0.6 : 1,
                            display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0,
                          }}
                        >
                          {isCompleting ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                          Move Here
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 1-Tap Quick Seat From Waitlist (Empty & Unheld Seat) */}
            {!heldInfo && (
              <div style={{
                background: '#040D18',
                border: '1px solid #1054AE60',
                borderRadius: 12,
                padding: 12,
                boxShadow: 'var(--sd-panel-depth), 0 0 16px rgba(16, 84, 174, 0.12)',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                  <span style={{ fontSize: 13, fontWeight: 800, color: '#F2F7FF', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Zap size={14} color="#F2F7FF" /> Quick Seat From Waitlist
                  </span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>
                    {tableGameType ? `${tableGameType} ${tableStakes}`.trim() : 'All Waiting'}
                  </span>
                </div>

                {loadingWaitlist ? (
                  <div style={{ padding: 14, textAlign: 'center', color: '#9FB3C8', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                    <Loader2 size={14} color="#F2F7FF" className="animate-spin" /> Loading Waitlist...
                  </div>
                ) : quickSeatList.length === 0 ? (
                  <div style={{ padding: '8px 4px', color: '#9FB3C8', fontSize: 12 }}>
                    No Matching Players Waiting
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {quickSeatList.map((w) => {
                      const isCalled = w.status === 'called';
                      const isSeatingThis = busy && seatingId === w.id;
                      return (
                        <div
                          key={w.id}
                          style={{
                            padding: '10px 12px',
                            borderRadius: 10,
                            background: '#132A42',
                            border: `1px solid ${isCalled ? '#1054AE80' : '#2A4560'}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 14, fontWeight: 800, color: '#F2F7FF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {w.player_name || w.name || 'Player'}
                              </span>
                              {isCalled && (
                                <span style={{
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  fontSize: 12,
                                  fontWeight: 700,
                                  background: 'rgba(16, 84, 174, 0.18)',
                                  color: '#F2F7FF',
                                  border: '1px solid #1054AE60',
                                }}>
                                  Called
                                </span>
                              )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, fontSize: 12, color: '#BDD0E2', flexWrap: 'wrap' }}>
                              <span style={{ color: '#F2F7FF', fontWeight: 700 }}>
                                {`${(w.game_type || '').toUpperCase()} ${w.stakes || ''}`.trim() || 'Cash Game'}
                              </span>
                              <span style={{ color: '#9FB3C8' }}>·</span>
                              <span style={{ color: '#9FB3C8' }}>
                                {formatWaitTime(w, openedAt)}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSeatFromWaitlist(w)}
                            style={{
                              minHeight: 44,
                              padding: '0 14px',
                              borderRadius: 8,
                              background: '#1054AE',
                              border: '1px solid #1054AE',
                              color: '#040D18',
                              fontSize: 12,
                              fontWeight: 800,
                              cursor: busy ? 'not-allowed' : 'pointer',
                              opacity: busy ? 0.6 : 1,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 5,
                              flexShrink: 0,
                            }}
                          >
                            {isSeatingThis ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />}
                            Seat Now
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Scan Member QR To Sit Player */}
            <div style={{
              background: '#040D18',
              border: '1px solid #1054AE70',
              borderRadius: 12,
              padding: 12,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 800, color: '#F2F7FF', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <QrCode size={14} color="#F2F7FF" /> Sit Player By Member QR
                </span>
                {qrScanning ? (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => {
                        const next = qrCameraFacing === 'environment' ? 'user' : 'environment';
                        setQrCameraFacing(next);
                        startQrCamera(next);
                      }}
                      style={{ background: '#132A42', border: '1px solid #445E77', borderRadius: 8, padding: '4px 8px', color: '#F2F7FF', fontSize: 11, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      <RefreshCw size={12} /> Flip
                    </button>
                    <button
                      type="button"
                      onClick={stopQrCamera}
                      style={{ background: '#132A42', border: '1px solid #445E77', borderRadius: 8, padding: '4px 8px', color: '#BDD0E2', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                    >
                      Stop
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => startQrCamera()}
                    style={{ background: '#0C55C0', border: '1px solid #1054AE', borderRadius: 8, padding: '5px 10px', color: '#FFFFFF', fontSize: 11, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  >
                    <Camera size={12} /> Camera Scan
                  </button>
                )}
              </div>
              {qrTransferPrompt && (
                <div
                  role="region"
                  aria-label="Move Already Seated Player"
                  style={{ background: '#040D18', border: '1px solid #1054AE', borderRadius: 10, padding: 10, marginBottom: 8, display: 'flex', flexDirection: 'column', gap: 8 }}
                >
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>
                    {qrTransferPrompt.playerName} Is At Table {qrTransferPrompt.fromTable} Seat {qrTransferPrompt.fromSeat}
                  </div>
                  <SatinButton
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    onClick={() => handleSeatByQr(qrTransferPrompt.qrCode, { moveExisting: true })}
                  >
                    Move To Table {tableNum} Seat {seatNumber} (Keep Clock)
                  </SatinButton>
                </div>
              )}
              {qrScanning && (
                <div style={{ position: 'relative', borderRadius: 10, overflow: 'hidden', background: '#000', marginBottom: 8, border: '1px solid #445E77' }}>
                  <video ref={qrVideoRef} autoPlay playsInline muted style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', display: 'block' }} />
                </div>
              )}
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  value={qrInput}
                  onChange={(e) => setQrInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSeatByQr((e.currentTarget?.value ?? qrInput).trim());
                    }
                  }}
                  placeholder="Scan QR Card Or Enter Member #..."
                  style={{ flex: 1, minHeight: 38, padding: '0 10px', borderRadius: 8, background: '#132A42', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 12 }}
                />
                <button
                  type="button"
                  disabled={busy || !qrInput.trim()}
                  onClick={() => handleSeatByQr(qrInput)}
                  style={{ minHeight: 38, padding: '0 14px', borderRadius: 8, background: '#0C55C0', border: '1px solid #1054AE', color: '#FFFFFF', fontSize: 12, fontWeight: 700, cursor: busy ? 'not-allowed' : 'pointer', opacity: (busy || !qrInput.trim()) ? 0.55 : 1 }}
                >
                  Sit
                </button>
              </div>
            </div>

            {/* Full / Additional Seat From Waitlist */}
            {(heldInfo || remainingWaitlist.length > 0 || otherWaitlist.length > 0) && (
              <div style={{ background: '#040D18', border: '1px solid #2A4560', borderRadius: 12, padding: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <UserPlus size={14} /> {heldInfo ? 'Seat From Waitlist' : 'More Waitlist Players'}
                  </span>
                  {otherWaitlist.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAllWaitlist((v) => !v)}
                      style={{ background: 'none', border: 'none', color: '#9FB3C8', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                    >
                      {showAllWaitlist ? 'Matching Only' : `Show All (${matchingWaitlist.length + otherWaitlist.length})`}
                    </button>
                  )}
                </div>

                {loadingWaitlist ? (
                  <div style={{ padding: 16, textAlign: 'center', color: '#9FB3C8', fontSize: 12 }}>
                    Loading Waitlist...
                  </div>
                ) : (heldInfo ? displayList : remainingWaitlist).length === 0 ? (
                  <div style={{ padding: '10px 4px', color: '#9FB3C8', fontSize: 12 }}>
                    {heldInfo ? 'No Players Waiting For This Game' : 'Tap Show All For Other Stakes'}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 200, overflowY: 'auto' }}>
                    {(heldInfo ? displayList : remainingWaitlist).slice(0, 12).map((w) => (
                      <button
                        key={w.id}
                        type="button"
                        disabled={busy}
                        onClick={() => handleSeatFromWaitlist(w)}
                        style={{
                          width: '100%', minHeight: 44, padding: '8px 12px', borderRadius: 8,
                          background: '#132A42', border: '1px solid #2A4560',
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                          color: '#F2F7FF', cursor: busy ? 'not-allowed' : 'pointer', textAlign: 'left',
                        }}
                      >
                        <span style={{ fontSize: 13, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {w.player_name || w.name || 'Player'}
                        </span>
                        <span style={{ fontSize: 12, color: '#F2F7FF', flexShrink: 0 }}>
                          {(w.game_type || '').toUpperCase()} {w.stakes || ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Hold Seat Form */}
            <form onSubmit={handleHoldSeat} style={{ background: '#040D18', border: '1px solid #2A4560', borderRadius: 12, padding: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Lock size={14} /> Hold Seat
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                <input
                  type="text"
                  value={holdName}
                  onChange={(e) => setHoldName(e.target.value)}
                  placeholder="Player Name For Hold"
                  aria-label="Player Name For Hold"
                  style={{
                    flex: 1, minHeight: 44, padding: '0 12px', borderRadius: 8,
                    background: '#0A1829', border: '1px solid #2A4560',
                    color: '#F2F7FF', fontSize: 13, outline: 'none',
                  }}
                />
                <div style={{ display: 'flex', gap: 4 }}>
                  {[5, 10, 15].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setHoldMinutes(m)}
                      style={{
                        minWidth: 40, minHeight: 44, borderRadius: 8,
                        background: holdMinutes === m ? '#0C55C0' : '#132A42',
                        border: `1px solid ${holdMinutes === m ? '#1054AE' : '#2A4560'}`,
                        color: '#F2F7FF', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                      }}
                    >
                      {m}m
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                style={{ ...actionBtn('#132A42', '#1054AE', '#1054AE50', busy), width: '100%' }}
              >
                <Lock size={14} /> Hold Seat {seatNumber}
              </button>
            </form>

            {/* Open Dealer View */}
            {tableNum != null && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  router.push(`/commander/dealer/${tableNum}`);
                }}
                style={actionBtn('#0C55C0', '#fff', '#1054AE', false)}
              >
                <ExternalLink size={15} /> Open Dealer Tablet (Table {tableNum})
              </button>
            )}
          </div>
        )}
    </SatinDialog>
  );
}

function actionBtn(bg, color, border, disabled) {
  return {
    minHeight: 44,
    padding: '0 14px',
    borderRadius: 10,
    background: bg,
    color,
    border: `1px solid ${border}`,
    fontSize: 13,
    fontWeight: 700,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.5 : 1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  };
}
