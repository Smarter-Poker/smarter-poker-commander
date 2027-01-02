/**
 * Unified Tablet QR / Wedge / Web NFC / Manual "Sit Player" Modal (Wave 4)
 * Lazy-loaded via next/dynamic({ ssr: false }) on /commander/tablet/[tableNumber]
 * so the table tablet First-Load JS stays strictly under budget.
 *
 * Supports all 4 table-side scan inputs cleanly:
 *  1. Live Camera QR scanner (BarcodeDetector + zxing-wasm fallback for iPad Safari,
 *     preferred camera memory, low-light torch toggle, dim-room reticle, wake lock + visibility reclaim)
 *  2. Hardware USB / Bluetooth HID QR wedge scanners (attachWindowHardwareWedge + HARDWARE_SCAN_EVENT)
 *  3. Web NFC tap button (Android Chrome when isWebNfcSupported())
 *  4. Manual card code entry
 *
 * Features:
 *  - Rapid-Seat Mode ("Rapid Seat: Auto-Next Seat", persisted in sessionStorage):
 *    plays confirmation chime, flashes 900ms high-contrast banner, auto-advances to next open seat
 *  - 1-Tap Table-to-Table Transfer (Move From Table X Seat Y -> Here) preserving time clock
 *  - Seated-Player Quick Actions when scanning an already-seated player at this table
 *  - Dealer Badge QR (STAFF-...) scan logs dealer down via POST /api/commander/tables/dealer-scan
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Camera, X, RefreshCw, CheckCircle2, AlertTriangle, Loader2, QrCode, Lock, Nfc, Zap,
  ArrowRightLeft, Flashlight, LogOut,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import { deviceCredentialFetch, getDeviceCredential } from '../../../lib/commander/deviceCredentialClient';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { playSuccess } from '../../../lib/commander/soundEngine';
import {
  HARDWARE_SCAN_EVENT,
  attachWindowHardwareWedge,
  classifyHardwareScan,
  isStaffBadgeScan,
} from '../../../lib/commander/hardwareWedge';
import {
  CASH_SCAN_HINT,
  TOURNAMENT_SCAN_HINT,
  autoSubmitSeatCode,
  cameraFailureText,
  focusScanField,
  hardwareSeatScan,
  seatScanCode,
} from '../../../lib/commander/seatScanInput';
import {
  getPreferredTabletCameraFacing,
  playScanTone,
  recordScanTelemetry,
  setPreferredTabletCameraFacing,
} from '../../../lib/commander/scanFeedback';
import {
  CAMERA_IDLE_SLEEP_MS,
  acquireTabletCameraStream,
  computeAdaptiveScanDelayMs,
  createCameraTabLease,
  formatCameraError,
  recordCameraScanMetric,
} from '../../../lib/commander/cameraErrors';
import {
  applyCameraZoomAndFocus,
  isCameraTorchSupported,
  setCameraTorch,
} from '../../../lib/commander/cameraLifecycle';
import {
  isWebNfcSupported,
  startNfcScan,
} from '../../../lib/commander/nfcReader';
import {
  enqueuePendingAction,
  isNetworkWriteError,
  listPendingActions,
  removePendingAction,
  retryPendingAction,
} from '../../../lib/commander/offlineActionQueue';
import {
  JAQK_SAMPLE_PLAYER_CARDS,
  JAQK_SAMPLE_STAFF_BADGE,
  isClubJaqkDemoBrowserSession,
} from '../../../lib/commander/clubJaqkDemoSession';
import { buildSimulatedMemberQrPayload } from '../../../lib/commander/clubJaqkDemoScanSimulator';

export const RAPID_SEAT_STORAGE_KEY = 'commander_tablet_rapid_seat';
export const RAPID_SEAT_BANNER_MS = 900;

function extractErr(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function makeScanIdempotencyKey() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* fallback */
  }
  return `scan_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function playRapidSeatChime() {
  try {
    const played = playSuccess();
    if (played) return true;
  } catch {
    /* fallback below */
  }
  if (typeof window === 'undefined') return false;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioCtx !== 'function') return false;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const tone = (freq, offset, dur) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.14, now + offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
    };
    tone(880, 0, 0.09);
    tone(1318.5, 0.09, 0.14);
    setTimeout(() => {
      try { ctx.close?.().catch?.(() => {}); } catch { /* ignore */ }
    }, 450);
    return true;
  } catch {
    return false;
  }
}

const NO_SEATS = [];

export default function TabletSeatScanModal({
  open,
  tableNumber,
  venueId,
  initialSeat = null,
  initialCode = '',
  openSeats: offeredSeats = NO_SEATS,
  mode = 'cash',
  scanIntent = 'auto',
  tournamentName = '',
  fetchFn = null,
  onSeated,
  onRequestPair,
  onClose,
}) {
  // No seat is picked at a tournament table: the entry already names it.
  const openSeats = mode === 'tournament' ? NO_SEATS : offeredSeats;
  const [selectedSeat, setSelectedSeat] = useState(initialSeat || openSeats[0] || null);
  const [facingMode, setFacingMode] = useState(() => getPreferredTabletCameraFacing('user'));
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [zoomSupported, setZoomSupported] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [cameraPauseReason, setCameraPauseReason] = useState('wake');
  const [quickReplacePrompt, setQuickReplacePrompt] = useState(null);
  const [wrongTableAlert, setWrongTableAlert] = useState(null);
  const [queuedScans, setQueuedScans] = useState([]);
  const [retryingQueue, setRetryingQueue] = useState(false);

  const refreshQueuedScans = useCallback(() => {
    if (!venueId) {
      setQueuedScans([]);
      return;
    }
    const items = listPendingActions(venueId).filter(
      (it) =>
        (it?.url === '/api/commander/dealer/player-scan-in' || it?.url === '/api/commander/tables/dealer-scan') &&
        Number(it?.body?.table_number) === Number(tableNumber)
    );
    setQueuedScans(items);
  }, [venueId, tableNumber]);

  useEffect(() => {
    if (open) refreshQueuedScans();
  }, [open, refreshQueuedScans]);
  const [scanning, setScanning] = useState(false);
  const [cameraFailed, setCameraFailed] = useState(false);
  const cameraFailedRef = useRef(false);
  const codeInputRef = useRef(null);
  const [cameraPaused, setCameraPaused] = useState(false);
  const [burstSeatedCount, setBurstSeatedCount] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [undoingDealerPush, setUndoingDealerPush] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [needsPair, setNeedsPair] = useState(false);
  const [seatedBanner, setSeatedBanner] = useState(null);
  const [rapidFlashBanner, setRapidFlashBanner] = useState(null);
  const [tableFullBanner, setTableFullBanner] = useState(false);
  const [rapidSeat, setRapidSeat] = useState(false);
  const [nfcSupported, setNfcSupported] = useState(false);
  const [nfcListening, setNfcListening] = useState(false);
  const [transferPrompt, setTransferPrompt] = useState(null);

  const mountedRef = useRef(true);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanTimerRef = useRef(null);
  const idleSleepTimerRef = useRef(null);
  const tabLeaseRef = useRef(null);
  const rapidTimerRef = useRef(null);
  const wakeLockRef = useRef(null);
  const wakeLockReqIdRef = useRef(0);
  const decoderRef = useRef(null);
  const stopNfcRef = useRef(null);
  const busyRef = useRef(false);
  const seatByCodeRef = useRef(null);
  const startCameraRef = useRef(null);
  const startNfcRef = useRef(null);
  const lastAutoSeatRef = useRef('');
  const autoSubmittedInitialRef = useRef('');
  const selectedSeatRef = useRef(selectedSeat);
  selectedSeatRef.current = selectedSeat;
  const openSeatsRef = useRef(openSeats);
  openSeatsRef.current = openSeats;
  const rapidSeatRef = useRef(rapidSeat);
  rapidSeatRef.current = rapidSeat;
  const nfcWasActiveRef = useRef(false);

  const clearRapidTimer = useCallback(() => {
    if (rapidTimerRef.current) {
      clearTimeout(rapidTimerRef.current);
      rapidTimerRef.current = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current) {
      clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (idleSleepTimerRef.current) {
      clearTimeout(idleSleepTimerRef.current);
      idleSleepTimerRef.current = null;
    }
    if (rapidTimerRef.current) {
      clearTimeout(rapidTimerRef.current);
      rapidTimerRef.current = null;
    }
    if (streamRef.current) {
      try {
        streamRef.current.getTracks().forEach((t) => {
          try { t.onended = null; } catch { /* ignore */ }
          t.stop();
        });
      } catch {
        /* ignore track cleanup errors */
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {
        /* ignore */
      }
    }
    if (mountedRef.current) {
      setTorchOn(false);
      setTorchSupported(false);
      setZoomSupported(false);
      setScanning(false);
    }
  }, []);

  const stopNfc = useCallback(() => {
    if (stopNfcRef.current) {
      try {
        stopNfcRef.current();
      } catch {
        /* ignore */
      }
      stopNfcRef.current = null;
    }
    if (mountedRef.current) setNfcListening(false);
  }, []);

  const getFetchImpl = useCallback(() => {
    if (typeof fetchFn === 'function') return fetchFn;
    const hasStaff = Boolean(getStaffSession());
    const hasDeviceCred = Boolean(getDeviceCredential(venueId, tableNumber));
    return (!hasDeviceCred && hasStaff)
      ? commanderFetch
      : deviceCredentialFetch(venueId, tableNumber);
  }, [fetchFn, venueId, tableNumber]);

  // Load persisted Rapid-Seat preference and Web NFC capability on mount
  useEffect(() => {
    mountedRef.current = true;
    setNfcSupported(isWebNfcSupported());
    if (typeof window !== 'undefined' && window.sessionStorage) {
      try {
        setRapidSeat(window.sessionStorage.getItem(RAPID_SEAT_STORAGE_KEY) === '1');
      } catch {
        /* ignore storage errors */
      }
    }
    return () => {
      mountedRef.current = false;
      clearRapidTimer();
      stopCamera();
      stopNfc();
    };
  }, [clearRapidTimer, stopCamera, stopNfc]);

  const toggleRapidSeat = () => {
    setRapidSeat((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined' && window.sessionStorage) {
        try {
          window.sessionStorage.setItem(RAPID_SEAT_STORAGE_KEY, next ? '1' : '0');
        } catch {
          /* ignore */
        }
      }
      return next;
    });
  };

  const cameraSessionRef = useRef(0);
  const cameraStartMsRef = useRef(0);
  const openRef = useRef(open);
  openRef.current = open;
  const wrongTableAlertRef = useRef(wrongTableAlert);
  wrongTableAlertRef.current = wrongTableAlert;
  const seatedBannerRef = useRef(seatedBanner);
  seatedBannerRef.current = seatedBanner;
  const rapidFlashBannerRef = useRef(rapidFlashBanner);
  rapidFlashBannerRef.current = rapidFlashBanner;
  const tableFullBannerRef = useRef(tableFullBanner);
  tableFullBannerRef.current = tableFullBanner;
  const transferPromptRef = useRef(transferPrompt);
  transferPromptRef.current = transferPrompt;

  const scheduleDetect = useCallback(() => {
    if (!streamRef.current) return;
    if (scanTimerRef.current) {
      clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    const activeSession = cameraSessionRef.current;
    const delay = computeAdaptiveScanDelayMs(Date.now() - cameraStartMsRef.current, {
      hidden: typeof document !== 'undefined' && document.hidden,
    });
    if (delay === null) {
      scanTimerRef.current = setTimeout(scheduleDetect, 600);
      return;
    }
    scanTimerRef.current = setTimeout(async () => {
      if (!streamRef.current || !mountedRef.current || !openRef.current || cameraSessionRef.current !== activeSession) return;
      const videoEl = videoRef.current;
      if (!videoEl || videoEl.readyState < 2 || typeof decoderRef.current !== 'function') {
        scheduleDetect();
        return;
      }
      try {
        const t0 = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
        const decoded = await decoderRef.current(videoEl);
        if (!streamRef.current || !mountedRef.current || !openRef.current || cameraSessionRef.current !== activeSession) return;
        if (decoded?.ok && decoded.value) {
          const isNative = decoded.via === 'native';
          if (isNative) {
            const t1 = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
            recordCameraScanMetric({ engine: 'native', decodeMs: Math.max(0, Math.round(t1 - t0)) });
          }
          const normalized = seatScanCode(decoded.value);
          if (normalized) {
            await seatByCodeRef.current?.(normalized, { scanSource: isNative ? 'camera_native' : 'camera_zxing' });
            return;
          }
        }
      } catch {
        // Keep scanning on transient frame decode errors
      }
      if (streamRef.current && mountedRef.current && openRef.current && cameraSessionRef.current === activeSession) {
        scheduleDetect();
      }
    }, delay);
  }, []);

  const startCamera = useCallback(async (preferredFacing) => {
    const isRetry = cameraFailedRef.current;
    cameraFailedRef.current = false;
    setCameraFailed(false);
    const targetFacing = preferredFacing || facingMode;
    const sessionId = ++cameraSessionRef.current;
    stopCamera();
    stopNfc();
    setErrorMsg('');
    setSeatedBanner(null);
    setTableFullBanner(false);
    setTransferPrompt(null);
    setQuickReplacePrompt(null);
    setWrongTableAlert(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      recordCameraScanMetric({ errorCode: 'CameraUnavailableError' });
      cameraFailedRef.current = true;
      setCameraFailed(true);
      setErrorMsg(cameraFailureText('Camera Is Unavailable On This Device. Use QR Scanner, NFC, Or Enter Card Code Below.', isRetry));
      return;
    }
    try {
      tabLeaseRef.current?.claim();
      const stream = await acquireTabletCameraStream(targetFacing);
      if (!mountedRef.current || !openRef.current || cameraSessionRef.current !== sessionId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const videoTrack = stream.getVideoTracks?.()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (mountedRef.current && openRef.current && streamRef.current === stream) {
            setCameraPauseReason('wake');
            setCameraPaused(true);
          }
        };
      }
      setTorchSupported(isCameraTorchSupported(videoTrack));
      setTorchOn(false);
      setCameraPaused(false);
      applyCameraZoomAndFocus(videoTrack, zoomLevel).then((res) => {
        if (mountedRef.current && streamRef.current === stream) {
          setZoomSupported(Boolean(res?.zoomSupported));
        }
      }).catch(() => {});
      const [{ ensureQrFallbackInstalled }, { decodeQrFromSource }] = await Promise.all([
        import('../../../lib/commander/registerQrFallback'),
        import('../../../lib/commander/qrDecode'),
      ]);
      if (!mountedRef.current || !openRef.current || cameraSessionRef.current !== sessionId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      ensureQrFallbackInstalled();
      decoderRef.current = decodeQrFromSource;
      streamRef.current = stream;
      cameraStartMsRef.current = Date.now();
      idleSleepTimerRef.current = setTimeout(() => {
        if (mountedRef.current && openRef.current && streamRef.current === stream) {
          cameraSessionRef.current += 1;
          stopCamera();
          setCameraPauseReason('battery');
          setCameraPaused(true);
        }
      }, CAMERA_IDLE_SLEEP_MS);
      setScanning(true);
    } catch (err) {
      recordCameraScanMetric({ errorCode: String(err?.name || 'CameraError') });
      if (cameraSessionRef.current === sessionId) {
        stopCamera();
        cameraFailedRef.current = true;
        setCameraFailed(true);
        setErrorMsg(cameraFailureText(formatCameraError(err, { manualHint: 'Scan Or Type The Code Below.' }), isRetry));
      }
    }
  }, [facingMode, zoomLevel, stopCamera, stopNfc]);
  startCameraRef.current = startCamera;

  const startNfcTap = useCallback(() => {
    if (!isWebNfcSupported()) {
      setErrorMsg('NFC Card Reading Is Not Supported On This Device.');
      return;
    }
    stopCamera();
    stopNfc();
    setErrorMsg('');
    setSeatedBanner(null);
    setTableFullBanner(false);
    setNfcListening(true);
    stopNfcRef.current = startNfcScan(
      (code) => {
        stopNfc();
        seatByCodeRef.current?.(code, { scanSource: 'nfc' });
      },
      (err) => {
        if (mountedRef.current) {
          setNfcListening(false);
          setErrorMsg(err?.message || 'NFC Scan Failed. Try Again Or Enter Code Manually.');
        }
      }
    );
  }, [stopCamera, stopNfc]);
  startNfcRef.current = startNfcTap;

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track || !torchSupported) return;
    const outcome = await setCameraTorch(track, !torchOn);
    if (outcome.ok) {
      setTorchOn(outcome.torch);
    } else {
      setTorchSupported(false);
    }
  };

  const handleToggleZoom = async () => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track || !zoomSupported) return;
    const nextZoom = zoomLevel >= 1.4 ? 1 : 1.5;
    const res = await applyCameraZoomAndFocus(track, nextZoom);
    if (res?.zoomSupported) {
      setZoomLevel(res.appliedZoom >= 1.25 ? 1.5 : 1);
    }
  };

  const triggerHaptic = (pattern) => {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch { /* ignore */ }
  };

  const seatByCode = useCallback(async (rawCode, { moveExisting = false, confirmReplace = false, forcePlayer = false, scanSource = 'manual_code' } = {}) => {
    const normalized = seatScanCode(rawCode);
    if (!normalized || busyRef.current) return;
    busyRef.current = true;
    clearRapidTimer();
    const hadNfc = Boolean(stopNfcRef.current);
    nfcWasActiveRef.current = hadNfc;
    stopCamera();
    stopNfc();
    setSubmitting(true);
    setErrorMsg('');
    setNeedsPair(false);
    setSeatedBanner(null);
    setRapidFlashBanner(null);
    setTableFullBanner(false);
    setTransferPrompt(null);
    setQuickReplacePrompt(null);

    // Dealer Badge QR Scan (STAFF-... or explicit scanIntent='dealer' mode) logs dealer down cleanly at this table
    const classified = classifyHardwareScan(normalized);
    const isDealerScan = !forcePlayer && (scanIntent === 'dealer' || isStaffBadgeScan(classified)) && !moveExisting;

    try {
      const targetSeatNum = selectedSeatRef.current;
      const fetchImpl = getFetchImpl();

      if (isDealerScan) {
        const res = await fetchImpl('/api/commander/tables/dealer-scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            qr_code: normalized,
            table_number: parseInt(tableNumber, 10),
            ...(venueId ? { venue_id: venueId } : {}),
            guard_recent_swap: true,
            ...(confirmReplace ? { confirm_replace: true } : {}),
            ...(scanSource ? { scan_source: scanSource } : {}),
          }),
        });
        const json = await readJson(res);
        if (!mountedRef.current) return;
        if (!res.ok || !json?.success) {
          if (res.status === 409 && json?.code === 'RECENT_DEALER_SWAP') {
            playScanTone('error');
            triggerHaptic([80, 40, 80]);
            setQuickReplacePrompt({
              qrCode: normalized,
              scanSource,
              currentDealerName: json.current_dealer_name || 'Current Dealer',
              secondsAgo: json.seconds_ago || 1,
            });
            return;
          }
          playScanTone('error');
          triggerHaptic([140]);
          if (res.status === 401 || json?.error?.code === 'AUTH_REQUIRED') {
            setNeedsPair(true);
            setErrorMsg('This Tablet Needs To Be Paired Before Scanning Dealers.');
            return;
          }
          if (res.status === 403 && json?.code === 'BADGE_REVOKED') {
            setErrorMsg('This Dealer Badge Was Revoked Or Reissued. Use The Current Printed Badge.');
            return;
          }
          if (res.status === 422 || json?.code === 'DEALER_RECORD_NOT_FOUND') {
            setErrorMsg(extractErr(json, 'Could Not Add This Employee To The Dealer Roster. Please Try Again.'));
            return;
          }
          if (json?.code === 'STAFF_INACTIVE') {
            setErrorMsg('Dealer Badge Is Inactive. Ask Floor To Reactivate In Staff.');
            return;
          }
          if (json?.code === 'NON_DEALER_ROLE') {
            setErrorMsg('Staff Role Is Not Authorized To Deal. Update Role In Staff.');
            return;
          }
          if (json?.code === 'WRONG_VENUE_BADGE') {
            setErrorMsg('Badge Belongs To A Different Venue.');
            return;
          }
          setErrorMsg(extractErr(json, 'Could Not Scan Dealer Badge'));
          return;
        }
        const d = apiData(json);
        const dealerName = d.dealer_name || d.dealer?.name || 'Dealer';
        const hs = d.handoff_summary || null;
        const handoffParts = [];
        if (hs?.outgoing_dealer_name) handoffParts.push(`Out: ${hs.outgoing_dealer_name}`);
        if (hs?.down_number) handoffParts.push(`Down #${hs.down_number}`);
        if (hs?.meal_breaks > 0) handoffParts.push(`${hs.meal_breaks} Meal Break${hs.meal_breaks === 1 ? '' : 's'}`);
        if (hs?.pending_verify_count > 0) handoffParts.push(`${hs.pending_verify_count} Pending Verify`);
        if (hs?.open_floor_calls > 0) handoffParts.push(`${hs.open_floor_calls} Floor Call${hs.open_floor_calls === 1 ? '' : 's'}`);
        if (hs?.incoming_holds > 0) handoffParts.push(`${hs.incoming_holds} Seat Hold${hs.incoming_holds === 1 ? '' : 's'}`);
        playScanTone('success');
        triggerHaptic(d.push_string_warning ? [80, 40, 80] : [35, 30, 35]);
        setSeatedBanner({
          isDealer: true,
          alreadyActive: Boolean(d.already_active),
          action: 'dealer_assigned',
          playerName: dealerName,
          seatNumber: null,
          pushStringWarning: d.push_string_warning || null,
          subtitle: d.already_active
            ? `Already Dealing At Table ${d.table_number || tableNumber}`
            : handoffParts.length > 0
              ? `Table ${d.table_number || tableNumber} · ${handoffParts.join(' · ')}`
              : `Dealer Scanned Into Table ${d.table_number || tableNumber}`,
        });
        setManualCode('');
        broadcastChange('dealers');
        broadcastChange('tables');
        onSeated?.({ ...d, is_dealer: true, dealer_name: dealerName });
        return;
      }

      const idemKey = makeScanIdempotencyKey();
      const scanPayload = {
        qr_code: normalized,
        table_number: parseInt(tableNumber, 10),
        ...(targetSeatNum ? { seat_number: parseInt(targetSeatNum, 10) } : {}),
        ...(venueId ? { venue_id: venueId } : {}),
        ...(moveExisting ? { move_existing: true } : {}),
      };
      setWrongTableAlert(null);
      const res = await fetchImpl('/api/commander/dealer/player-scan-in', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
          'X-Idempotency-Key': idemKey,
        },
        body: JSON.stringify(scanPayload),
      });
      const json = await readJson(res);
      if (!mountedRef.current) return;
      if (res.status === 401 || json?.error?.code === 'AUTH_REQUIRED') {
        playScanTone('error');
        setNeedsPair(true);
        setErrorMsg('Pair This Tablet With A Staff PIN To Sit Players By QR Code.');
        return;
      }

      // Tournament Wrong-Table Scan (409 ALREADY_SEATED_OTHER_TABLE)
      if (res.status === 409 && json?.error?.code === 'ALREADY_SEATED_OTHER_TABLE') {
        playScanTone('error');
        setWrongTableAlert({
          playerName: json.member_name || 'Player',
          photoUrl: json.photo_url || null,
          tournamentName: json.tournament_name || 'Tournament',
          assignedTable: json.current_table_number || null,
          assignedSeat: json.current_seat_number || null,
          message: extractErr(json, 'Player Is Assigned To Another Tournament Table.'),
        });
        return;
      }

      // Wrong transfer ticket destination table (409 WRONG_TRANSFER_TABLE)
      if (res.status === 409 && json?.code === 'WRONG_TRANSFER_TABLE') {
        playScanTone('error');
        setWrongTableAlert({
          playerName: json.member_name || 'Transfer Player',
          photoUrl: null,
          tournamentName: 'Must-Move Transfer Ticket',
          assignedTable: json.assigned_table_number || null,
          assignedSeat: json.assigned_seat_number || null,
          message: extractErr(json, 'Transfer Ticket Is Assigned To Another Table.'),
        });
        return;
      }

      // Already seated elsewhere or at this table -> surface 1-Tap Transfer or Seated Quick Actions
      if (res.status === 400 && json?.error_code === 'ALREADY_SEATED') {
        playScanTone('alert');
        setTransferPrompt({
          qrCode: normalized,
          playerName: json.member_name || 'Player',
          photoUrl: json.photo_url || null,
          sessionId: json.current_session_id || null,
          fromTable: json.current_table_number || null,
          fromSeat: json.current_seat_number || null,
          sameTable: Boolean(json.same_table),
        });
        return;
      }

      if (!res.ok || !json?.success) {
        playScanTone('error');
        setErrorMsg(extractErr(json, 'Could Not Seat Player'));
        return;
      }
      const d = apiData(json);
      const seatNum = Number(d.seat_number || targetSeatNum || 0) || null;
      const playerName = d.player_name || d.entry?.player_name || 'Player';
      playRapidSeatChime();
      recordScanTelemetry({
        venueId,
        eventType: d.moved ? 'tablet_qr_transfer' : 'tablet_qr_seat',
        message: d.moved
          ? `Moved ${playerName} From Table ${d.from_table} Seat ${d.from_seat} To Table ${tableNumber} Seat ${seatNum}`
          : `Seated ${playerName} At Table ${tableNumber} Seat ${seatNum}`,
        memberId: d.member_id || null,
        tableNumber,
      });
      setManualCode('');
      broadcastChange('tables');
      if (d.mode === 'tournament' || mode === 'tournament') broadcastChange('tournaments');
      broadcastChange('members');
      onSeated?.(d);

      // Continuous Rapid-Seat Mode: flash 900ms banner, auto-advance to next open seat & keep scanner live
      if (rapidSeatRef.current) {
        setBurstSeatedCount((c) => c + 1);
        const remaining = (Array.isArray(openSeatsRef.current) ? openSeatsRef.current : [])
          .filter((s) => Number(s) !== Number(seatNum));
        const nextSeat = remaining[0] || null;
        setSelectedSeat(nextSeat);
        selectedSeatRef.current = nextSeat;
        setRapidFlashBanner({
          playerName,
          seatNumber: seatNum,
          nextSeat,
          waitlistCleared: Boolean(d.waitlist_cleared),
        });
        rapidTimerRef.current = setTimeout(() => {
          rapidTimerRef.current = null;
          if (!mountedRef.current) return;
          setRapidFlashBanner(null);
          if (!nextSeat) {
            stopCamera();
            stopNfc();
            setTableFullBanner(true);
          } else if (nfcWasActiveRef.current && isWebNfcSupported()) {
            startNfcRef.current?.();
          } else {
            startCameraRef.current?.();
          }
        }, RAPID_SEAT_BANNER_MS);
      } else {
        setSeatedBanner({
          playerName,
          photoUrl: d.photo_url || null,
          seatNumber: seatNum,
          mode: d.mode || mode || 'cash',
          action: d.action || null,
          alreadyRegistered: d.already_registered,
          currentChips: d.current_chips ?? null,
          timeMinutes: d.time_allocated_minutes ?? d.time_minutes ?? null,
          waitlistCleared: Boolean(d.waitlist_cleared),
          subtitle: d.moved
            ? `Moved From Table ${d.from_table} Seat ${d.from_seat} To Table ${tableNumber} Seat ${seatNum}`
            : null,
        });
      }
    } catch (err) {
      playScanTone('error');
      if (mountedRef.current && venueId && isNetworkWriteError(err)) {
        if (isDealerScan) {
          const queuedKey = `dealer_offline_${tableNumber}_${normalized}`;
          enqueuePendingAction(venueId, {
            url: '/api/commander/tables/dealer-scan',
            method: 'POST',
            body: {
              qr_code: normalized,
              table_number: parseInt(tableNumber, 10),
              venue_id: venueId,
            },
            idempotencyKey: queuedKey,
            label: `Dealer Scan Table ${tableNumber}`,
          });
        } else {
          const seatForQueue = selectedSeatRef.current || null;
          const queuedKey = `scanin_offline_${tableNumber}_${normalized}_${seatForQueue || 'auto'}`;
          enqueuePendingAction(venueId, {
            url: '/api/commander/dealer/player-scan-in',
            method: 'POST',
            body: {
              qr_code: normalized,
              table_number: parseInt(tableNumber, 10),
              ...(seatForQueue ? { seat_number: parseInt(seatForQueue, 10) } : {}),
              venue_id: venueId,
              ...(moveExisting ? { move_existing: true } : {}),
            },
            idempotencyKey: queuedKey,
            label: `Seat ${normalized.slice(0, 18)} At Table ${tableNumber}${seatForQueue ? ` Seat ${seatForQueue}` : ''}`,
          });
        }
        refreshQueuedScans();
        setErrorMsg('Wi-Fi Offline - Scan Queued Safely. Tap Retry Queued Scans Once Back Online.');
      } else if (mountedRef.current) {
        setErrorMsg(isDealerScan ? 'Network Error Scanning Dealer. Please Try Again.' : 'Network Error Seating Player. Please Try Again.');
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
      busyRef.current = false;
    }
  }, [venueId, tableNumber, mode, scanIntent, clearRapidTimer, stopCamera, stopNfc, getFetchImpl, onSeated, refreshQueuedScans]);
  seatByCodeRef.current = seatByCode;

  const handleUndoDealerPush = async () => {
    if (undoingDealerPush || !venueId) return;
    setUndoingDealerPush(true);
    setErrorMsg('');
    try {
      const fetchImpl = getFetchImpl();
      const res = await fetchImpl('/api/commander/dealers/undo-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId }),
      });
      const json = await readJson(res);
      if (!mountedRef.current) return;
      if (res.ok && json?.success) {
        playScanTone('success');
        setSeatedBanner(null);
        broadcastChange('dealers');
        broadcastChange('tables');
        onSeated?.({ undone: true, is_dealer: true });
        onClose?.();
      } else {
        playScanTone('error');
        setErrorMsg(extractErr(json, 'Unable To Undo Dealer Push'));
      }
    } catch {
      if (mountedRef.current) {
        playScanTone('error');
        setErrorMsg('Network Error Undoing Dealer Push');
      }
    } finally {
      if (mountedRef.current) setUndoingDealerPush(false);
    }
  };

  const handleRetryQueuedScans = async () => {
    if (!venueId || retryingQueue || queuedScans.length === 0) return;
    setRetryingQueue(true);
    setErrorMsg('');
    const fetchImpl = getFetchImpl();
    try {
      let succeeded = 0;
      for (const item of queuedScans) {
        const res = await retryPendingAction(venueId, item.id, fetchImpl);
        if (res.ok) {
          succeeded += 1;
          onSeated?.(apiData(res.json));
        }
      }
      refreshQueuedScans();
      if (succeeded > 0) {
        playScanTone('success');
        broadcastChange('tables');
        broadcastChange('tournaments');
        broadcastChange('members');
      }
    } finally {
      setRetryingQueue(false);
    }
  };

  const handleSeatedQuickAction = async (kind) => {
    if (!transferPrompt || submitting) return;
    if (kind === 'move') {
      await seatByCode(transferPrompt.qrCode, { moveExisting: true });
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    try {
      const endpoint = '/api/commander/dealer/player-unseat';
      const body = transferPrompt.sessionId
        ? { session_id: transferPrompt.sessionId }
        : { table_number: parseInt(tableNumber, 10), seat_number: transferPrompt.fromSeat, venue_id: venueId };
      const res = await getFetchImpl()(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        playScanTone('error');
        setErrorMsg(extractErr(json, 'Could Not Unseat Player'));
        return;
      }
      playScanTone('success');
      setSeatedBanner({
        playerName: transferPrompt.playerName,
        photoUrl: transferPrompt.photoUrl,
        seatNumber: transferPrompt.fromSeat,
        subtitle: `Cashed Out & Unseated From Table ${tableNumber} Seat ${transferPrompt.fromSeat}`,
      });
      setTransferPrompt(null);
      broadcastChange('tables');
      onSeated?.(apiData(json));
    } catch {
      playScanTone('error');
      setErrorMsg('Network Error Updating Seated Player');
    } finally {
      setSubmitting(false);
    }
  };

  // Attach MediaStream reliably once <video> mounts
  useEffect(() => {
    if (!scanning || !streamRef.current || !videoRef.current) return undefined;
    let cancelled = false;
    const videoEl = videoRef.current;
    videoEl.srcObject = streamRef.current;
    videoEl.play().catch(() => {}).finally(() => {
      if (!cancelled && streamRef.current) scheduleDetect();
    });
    return () => {
      cancelled = true;
    };
  }, [scanning, facingMode, scheduleDetect]);

  // Screen Wake Lock + visibilitychange safe camera reclaim for iOS/Android tablets
  // Uses a monotonic request token so rapid close/unmount never leaks an acquired sentinel.
  // Isolated on [open] so Wake Lock is never torn down/re-acquired per scan or camera flip.
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    let active = true;
    const releaseWakeLock = () => {
      const existing = wakeLockRef.current;
      wakeLockRef.current = null;
      if (existing) {
        try {
          existing.release?.().catch?.(() => {});
        } catch { /* ignore */ }
      }
    };
    const acquireWakeLock = async () => {
      if (!active || !navigator?.wakeLock?.request) return;
      const reqToken = ++wakeLockReqIdRef.current;
      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (!active || wakeLockReqIdRef.current !== reqToken) {
          try { sentinel?.release?.().catch?.(() => {}); } catch { /* ignore */ }
          return;
        }
        releaseWakeLock();
        wakeLockRef.current = sentinel;
      } catch {
        // unsupported or denied
      }
    };
    acquireWakeLock();

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        cameraSessionRef.current += 1;
        stopCamera();
      } else if (
        document.visibilityState === 'visible' &&
        openRef.current &&
        !busyRef.current &&
        !seatedBannerRef.current &&
        !rapidFlashBannerRef.current &&
        !tableFullBannerRef.current &&
        !transferPromptRef.current &&
        !wrongTableAlertRef.current
      ) {
        acquireWakeLock();
        startCameraRef.current?.();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      wakeLockReqIdRef.current += 1;
      document.removeEventListener('visibilitychange', onVisibility);
      releaseWakeLock();
    };
  }, [open, stopCamera]);

  // Sync seat selection & auto-start camera (or pre-submit initialCode) on open
  useEffect(() => {
    if (!open) {
      cameraSessionRef.current += 1;
      clearRapidTimer();
      stopCamera();
      stopNfc();
      setSeatedBanner(null);
      setRapidFlashBanner(null);
      setTableFullBanner(false);
      setTransferPrompt(null);
      setWrongTableAlert(null);
      setErrorMsg('');
      setNeedsPair(false);
      setManualCode('');
      setCameraFailed(false);
      cameraFailedRef.current = false;
      autoSubmittedInitialRef.current = '';
      return undefined;
    }
    const nextSeat = initialSeat || openSeats[0] || null;
    setSelectedSeat(nextSeat);
    selectedSeatRef.current = nextSeat;
    const trimmedInitial = String(initialCode || '').trim();
    if (trimmedInitial && autoSubmittedInitialRef.current !== trimmedInitial) {
      autoSubmittedInitialRef.current = trimmedInitial;
      setManualCode(trimmedInitial);
      seatByCodeRef.current?.(trimmedInitial);
      return () => {
        cameraSessionRef.current += 1;
        clearRapidTimer();
        stopCamera();
        stopNfc();
      };
    }
    startCameraRef.current?.();
    return () => {
      cameraSessionRef.current += 1;
      clearRapidTimer();
      stopCamera();
      stopNfc();
    };
  }, [open, initialSeat, initialCode]);

  // Keep selectedSeat valid if openSeats refreshes while the modal is open
  // Guard against rapid-seat banner / table-full banner so just-seated seat is never re-selected
  useEffect(() => {
    if (!open || tableFullBanner || rapidFlashBanner) return;
    if (openSeats.length === 0) {
      setSelectedSeat(null);
      return;
    }
    if (!selectedSeat || !openSeats.some((s) => Number(s) === Number(selectedSeat))) {
      setSelectedSeat(openSeats[0]);
    }
  }, [open, openSeats, selectedSeat, tableFullBanner, rapidFlashBanner]);

  // Auto-seat when a Bluetooth/USB scanner without Enter suffix types a structured QR code
  useEffect(() => {
    if (!open || submitting || seatedBanner || rapidFlashBanner || transferPrompt || wrongTableAlert) return undefined;
    const trimmed = manualCode.trim();
    if (!trimmed) {
      lastAutoSeatRef.current = '';
      return undefined;
    }
    if (trimmed === lastAutoSeatRef.current) return undefined;
    lastAutoSeatRef.current = ''; // new text: the same card may be scanned again
    const code = autoSubmitSeatCode(trimmed);
    if (!code) return undefined;
    const t = setTimeout(() => {
      lastAutoSeatRef.current = trimmed;
      seatByCodeRef.current?.(code);
    }, 260);
    return () => clearTimeout(t);
  }, [open, submitting, seatedBanner, rapidFlashBanner, transferPrompt, wrongTableAlert, manualCode]);

  // Capture Bluetooth / USB hardware-wedge scans directly on the table tablet
  useEffect(() => {
    if (!open) return undefined;
    const handleParsed = (parsed) => {
      // This window is waiting for a scan, so every code gets an answer here.
      const scan = hardwareSeatScan(parsed);
      if (!scan) return false;
      if (scan.refusal) {
        if (!busyRef.current) setErrorMsg(scan.refusal);
        return true;
      }
      seatByCodeRef.current?.(scan.code, { scanSource: 'hardware_wedge' });
      return true;
    };
    const onHardwareScan = (event) => {
      if (handleParsed(event?.detail)) event.preventDefault();
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    let detach = window.__commanderPowerHostActive
      ? () => {}
      : attachWindowHardwareWedge({ onScan: handleParsed });
    const onPowerHostReady = () => {
      detach();
      detach = () => {};
    };
    window.addEventListener('commander-power-host-ready', onPowerHostReady);
    return () => {
      window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
      window.removeEventListener('commander-power-host-ready', onPowerHostReady);
      detach();
    };
  }, [open]);

  // The code field is ready on open and again after a refusal.
  const codeFieldShown = open && !submitting && !seatedBanner && !rapidFlashBanner && !tableFullBanner
    && !transferPrompt && !wrongTableAlert && !quickReplacePrompt;
  useEffect(() => {
    if (codeFieldShown) focusScanField(codeInputRef.current);
  }, [codeFieldShown, errorMsg]);

  // Cross-tab BroadcastChannel camera lease + online auto-drain for queued offline scans
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const lease = createCameraTabLease({
      onYield: () => {
        if (mountedRef.current && streamRef.current) {
          cameraSessionRef.current += 1;
          stopCamera();
          setCameraPauseReason('other_tab');
          setCameraPaused(true);
        }
      },
    });
    tabLeaseRef.current = lease;
    const onOnline = () => {
      refreshQueuedScans();
    };
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
      lease.close();
      if (tabLeaseRef.current === lease) tabLeaseRef.current = null;
    };
  }, [open, stopCamera, refreshQueuedScans]);

  if (!open) return null;

  const isTournament = mode === 'tournament';
  // A tournament seat is sold at the cage. Here the dealer only checks who sat down.
  const verifyOnly = isTournament && scanIntent !== 'dealer';
  const hasStaffSession = Boolean(getStaffSession());
  const isJaqkDemoSession = typeof window !== 'undefined' && isClubJaqkDemoBrowserSession();

  return (
    <SatinDialog
      id="tablet-seat-scan-modal"
      open={open}
      onDismiss={() => {
        clearRapidTimer();
        stopCamera();
        stopNfc();
        onClose?.();
      }}
      label={scanIntent === 'dealer' ? `Dealer Scan-In - Table ${tableNumber}` : verifyOnly ? `Verify Player - Table ${tableNumber}` : selectedSeat ? `Sit Player - Seat ${selectedSeat}` : 'Sit Player - Scan QR'}
      sheetClassName="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-5 shadow-2xl text-[#F2F7FF]"
    >
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <QrCode className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="text-lg font-bold truncate">
              {scanIntent === 'dealer'
                ? `Dealer Scan-In · Table ${tableNumber}`
                : verifyOnly ? `Verify Player · Table ${tableNumber}` : selectedSeat ? `Sit Player · Seat ${selectedSeat}` : `Sit Player · Table ${tableNumber}`}
            </h3>
            {isTournament && tournamentName && (
              <p className="text-xs text-[#BDD0E2] truncate">{tournamentName}</p>
            )}
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => {
            clearRapidTimer();
            stopCamera();
            stopNfc();
            onClose?.();
          }}
          aria-label="Close Sit Player Scanner"
          style={{ minWidth: 44, minHeight: 44, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
        >
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      {scanIntent !== 'dealer' && (
        <p data-testid="seat-scan-hint" className="mb-3 text-sm font-bold text-[#F2F7FF]">
          {isTournament ? TOURNAMENT_SCAN_HINT : CASH_SCAN_HINT}
        </p>
      )}

      {/* Rapid-Seat Mode Toggle (Player mode only) */}
      {scanIntent !== 'dealer' && !isTournament && (
        <div className="mb-3 flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[#040D18] border border-[#445E77]">
          <div className="flex items-center gap-2 min-w-0">
            <Zap className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
            <span className="text-xs font-bold text-[#F2F7FF] truncate">Rapid Seat: Auto-Next Seat</span>
          </div>
          <SatinChip
            selected={rapidSeat}
            onClick={toggleRapidSeat}
            aria-label="Toggle Rapid Seat Auto-Next Seat"
            style={{ minWidth: 44, minHeight: 44 }}
            className="px-3 py-1 text-xs font-extrabold shrink-0"
          >
            {rapidSeat ? 'On' : 'Off'}
          </SatinChip>
        </div>
      )}

      {/* Seat Picker Pills (Player mode only) */}
      {scanIntent !== 'dealer' && openSeats.length > 0 && (
        <div className="mb-3">
          <p className="text-xs font-semibold text-[#BDD0E2] mb-1.5">Target Open Seat</p>
          <div className="flex flex-wrap gap-1.5">
            {openSeats.map((seatNum) => (
              <SatinButton
                key={seatNum}
                variant={Number(selectedSeat) === Number(seatNum) ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setSelectedSeat(seatNum)}
                style={{ minWidth: 44, minHeight: 44 }}
                className="px-3 py-1 text-xs font-bold"
              >
                Seat {seatNum}
              </SatinButton>
            ))}
          </div>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="mb-3 p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/50 text-xs font-semibold text-[#EF4444] space-y-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          {needsPair && typeof onRequestPair === 'function' && (
            <SatinButton
              variant="primary"
              size="sm"
              onClick={() => {
                clearRapidTimer();
                stopCamera();
                stopNfc();
                onClose?.();
                onRequestPair();
              }}
              style={{ minHeight: 44 }}
              className="w-full inline-flex items-center justify-center gap-1.5 text-xs"
            >
              <Lock className="w-3.5 h-3.5" aria-hidden="true" /> Pair This Tablet Now
            </SatinButton>
          )}
        </div>
      )}

      {submitting && (
        <div className="py-8 text-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF] mx-auto mb-2" />
          <p className="text-sm font-semibold text-[#BDD0E2]">
            {isTournament ? 'Checking The Entry...' : 'Verifying Card & Seating Player...'}
          </p>
        </div>
      )}

      {/* Rapid-Seat 900ms High-Contrast Flash Banner */}
      {rapidFlashBanner && !submitting && (
        <div
          role="status"
          data-testid="rapid-seat-flash-banner"
          className="mb-4 p-5 rounded-xl bg-[#1054AE]/25 border-2 border-[#1054AE] text-center space-y-2"
        >
          <CheckCircle2 className="w-11 h-11 text-[#F2F7FF] mx-auto" aria-hidden="true" />
          <p className="text-lg font-black text-[#F2F7FF]">
            {rapidFlashBanner.playerName} Seated{rapidFlashBanner.seatNumber ? ` - Seat ${rapidFlashBanner.seatNumber}` : ''}
          </p>
          <p className="text-xs font-bold text-[#BDD0E2]">
            {rapidFlashBanner.nextSeat
              ? `Burst Seated ${burstSeatedCount} · Advancing To Seat ${rapidFlashBanner.nextSeat}...`
              : `Burst Seated ${burstSeatedCount} · Table Full - Stopping Scanner`}
          </p>
          {rapidFlashBanner.waitlistCleared && (
            <p className="text-[11px] font-bold text-[#F2F7FF]">
              Waitlist Entry Automatically Cleared
            </p>
          )}
        </div>
      )}

      {/* Table Full Banner After Rapid-Seat Completes */}
      {tableFullBanner && !submitting && !rapidFlashBanner && (
        <div
          role="status"
          className="mb-4 p-4 rounded-xl bg-[#1054AE]/20 border border-[#1054AE] text-center space-y-3"
        >
          <CheckCircle2 className="w-10 h-10 text-[#F2F7FF] mx-auto" aria-hidden="true" />
          <div>
            <p className="text-base font-bold text-[#F2F7FF]">Table Full - All Seats Filled</p>
            <p className="text-xs text-[#BDD0E2]">Rapid Seat Stopped Automatically.</p>
          </div>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => {
              clearRapidTimer();
              stopCamera();
              stopNfc();
              onClose?.();
            }}
            style={{ minHeight: 44 }}
            className="w-full text-xs font-bold"
          >
            Done
          </SatinButton>
        </div>
      )}

      {/* 1-Tap Table-to-Table Transfer & Seated-Player Quick Actions */}
      {transferPrompt && !submitting && (
        <div
          role="region"
          aria-label="Seated Player Transfer Actions"
          data-testid="tablet-transfer-prompt"
          className="mb-4 p-4 rounded-xl bg-[#040D18] border border-[#1054AE] space-y-3"
        >
          <div className="flex items-center gap-3">
            {transferPrompt.photoUrl ? (
              <img
                src={transferPrompt.photoUrl}
                alt={transferPrompt.playerName}
                className="w-12 h-12 rounded-xl object-cover border border-[#2A4560] shrink-0"
              />
            ) : (
              <div className="w-12 h-12 rounded-xl bg-[#132A42] border border-[#2A4560] flex items-center justify-center shrink-0">
                <ArrowRightLeft className="w-5 h-5 text-[#F2F7FF]" />
              </div>
            )}
            <div className="min-w-0">
              <p className="text-sm font-bold text-[#F2F7FF] truncate">{transferPrompt.playerName}</p>
              <p className="text-xs text-[#BDD0E2]">
                Currently Seated At Table {transferPrompt.fromTable} Seat {transferPrompt.fromSeat}
              </p>
            </div>
          </div>

          <div className="space-y-2">
            {selectedSeat && (
              <SatinButton
                variant="primary"
                size="sm"
                onClick={() => handleSeatedQuickAction('move')}
                style={{ minHeight: 44 }}
                className="w-full py-2.5 inline-flex items-center justify-center gap-1.5 text-xs font-bold"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                {transferPrompt.sameTable
                  ? `Move To Seat ${selectedSeat} (Keep Clock)`
                  : `Move From Table ${transferPrompt.fromTable} Seat ${transferPrompt.fromSeat} To Seat ${selectedSeat}`}
              </SatinButton>
            )}
            {transferPrompt.sameTable && hasStaffSession && (
              <div className="grid gap-2">
                <SatinButton
                  variant="danger"
                  size="sm"
                  onClick={() => handleSeatedQuickAction('unseat')}
                  style={{ minHeight: 44 }}
                  className="inline-flex items-center justify-center gap-1.5 text-xs"
                >
                  <LogOut className="w-3.5 h-3.5" /> Cash Out / Unseat
                </SatinButton>
              </div>
            )}
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => startCamera()}
              style={{ minHeight: 44 }}
              className="w-full text-xs"
            >
              Scan Another Card
            </SatinButton>
          </div>
        </div>
      )}

      {wrongTableAlert && !submitting && (
        <div
          role="alert"
          data-testid="tablet-wrong-tournament-table-alert"
          className="mb-4 p-4 rounded-xl bg-[#EF4444]/15 border-2 border-[#EF4444] text-center space-y-2.5"
        >
          {wrongTableAlert.photoUrl ? (
            <img
              src={wrongTableAlert.photoUrl}
              alt={wrongTableAlert.playerName}
              className="w-14 h-14 rounded-2xl object-cover border-2 border-[#EF4444] mx-auto"
            />
          ) : (
            <AlertTriangle className="w-9 h-9 text-[#EF4444] mx-auto" aria-hidden="true" />
          )}
          <div>
            <p className="text-base font-extrabold text-[#F2F7FF]">
              Wrong Tournament Table
            </p>
            <p className="text-sm font-bold text-[#F2F7FF] mt-0.5">
              {wrongTableAlert.playerName} Is Assigned To Table {wrongTableAlert.assignedTable || '?'}{wrongTableAlert.assignedSeat ? ` · Seat ${wrongTableAlert.assignedSeat}` : ''}
            </p>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              {wrongTableAlert.tournamentName} - Direct Player To Their Assigned Table Or Use TD Move Player.
            </p>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => {
              setWrongTableAlert(null);
              startCamera();
            }}
            className="w-full text-xs"
          >
            Scan Next Player
          </SatinButton>
        </div>
      )}

      {queuedScans.length > 0 && (
        <div
          data-testid="tablet-offline-scan-queue"
          className="mb-4 p-3 rounded-xl bg-[#0A1829] border border-[#1054AE] space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#F2F7FF]">
              Queued Offline Scans ({queuedScans.length})
            </span>
            <SatinButton
              variant="primary"
              size="sm"
              disabled={retryingQueue}
              onClick={handleRetryQueuedScans}
              className="text-xs px-2.5 py-1"
            >
              {retryingQueue ? 'Syncing...' : 'Retry Queued Scans'}
            </SatinButton>
          </div>
          <div className="space-y-1">
            {queuedScans.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2 text-[11px] text-[#BDD0E2] bg-[#040D18] rounded-lg px-2.5 py-1.5 border border-[#2A4560]">
                <span className="truncate">{item.label}</span>
                <button
                  type="button"
                  onClick={() => {
                    removePendingAction(venueId, item.id);
                    refreshQueuedScans();
                  }}
                  className="text-[#EF4444] font-semibold shrink-0"
                >
                  Discard
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {seatedBanner && !submitting && !rapidFlashBanner && (
        <div role="status" className="mb-4 p-4 rounded-xl bg-[#1054AE]/20 border border-[#1054AE] text-center space-y-3">
          {seatedBanner.photoUrl ? (
            <img
              src={seatedBanner.photoUrl}
              alt={seatedBanner.playerName}
              className="w-16 h-16 rounded-2xl object-cover border-2 border-[#1054AE] mx-auto"
            />
          ) : (
            <CheckCircle2 className="w-10 h-10 text-[#F2F7FF] mx-auto" aria-hidden="true" />
          )}
          <div>
            <p className="text-base font-bold text-[#F2F7FF]">
              {seatedBanner.isDealer
                ? `Dealer Push-In: ${seatedBanner.playerName}`
                : seatedBanner.mode === 'tournament'
                  ? `${seatedBanner.playerName} Verified`
                  : `${seatedBanner.playerName} Seated`}
            </p>
            <p className="text-xs text-[#BDD0E2]">
              {seatedBanner.subtitle || (
                <>
                  Table {tableNumber}{seatedBanner.seatNumber ? ` · Seat ${seatedBanner.seatNumber}` : ''}
                  {seatedBanner.currentChips ? ` · ${Number(seatedBanner.currentChips).toLocaleString()} Chips` : ''}
                  {!seatedBanner.currentChips && seatedBanner.timeMinutes ? ` · ${seatedBanner.timeMinutes} Min` : ''}
                </>
              )}
            </p>
            {seatedBanner.pushStringWarning && (
              <p className="text-[11px] font-bold text-[#F2F7FF] mt-1">
                {seatedBanner.pushStringWarning}
              </p>
            )}
            {seatedBanner.isDealer && !seatedBanner.alreadyActive && (
              <div className="mt-2">
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={undoingDealerPush}
                  onClick={handleUndoDealerPush}
                  style={{ minHeight: 40 }}
                  className="text-xs font-bold px-3"
                >
                  {undoingDealerPush ? 'Undoing...' : 'Wrong Table? Undo Push'}
                </SatinButton>
              </div>
            )}
            {seatedBanner.waitlistCleared && (
              <p data-testid="tablet-waitlist-cleared-badge" className="text-[11px] font-bold text-[#F2F7FF] mt-1">
                Waitlist Entry Automatically Cleared
              </p>
            )}
            {rapidSeat && !seatedBanner.isDealer && openSeats.filter((s) => Number(s) !== Number(seatedBanner.seatNumber)).length > 0 && (
              <p className="text-[11px] font-semibold text-[#F2F7FF] mt-1">
                Rapid-Seat Active - Advancing To Next Open Seat...
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <SatinButton
              variant="primary"
              size="sm"
              onClick={() => {
                if (!seatedBanner.isDealer) {
                  const remaining = openSeats.filter((s) => Number(s) !== Number(seatedBanner.seatNumber));
                  setSelectedSeat(remaining[0] || null);
                }
                startCameraRef.current?.();
              }}
              style={{ minHeight: 44 }}
              className="text-xs font-bold"
            >
              {seatedBanner.isDealer ? 'Scan Another Badge' : isTournament ? 'Verify Another Player' : 'Sit Another Player'}
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => {
                clearRapidTimer();
                stopCamera();
                stopNfc();
                onClose?.();
              }}
              style={{ minHeight: 44 }}
              className="text-xs font-bold"
            >
              Done
            </SatinButton>
          </div>
        </div>
      )}

      {/* Quick-Replace Confirmation (<15s Accidental Double-Push Guard) */}
      {quickReplacePrompt && !submitting && (
        <div
          role="alert"
          aria-live="polite"
          data-testid="tablet-quick-replace-prompt"
          className="mb-4 p-4 rounded-xl bg-[#1054AE]/20 border-2 border-[#1054AE] text-center space-y-3"
        >
          <AlertTriangle className="w-9 h-9 text-[#F2F7FF] mx-auto" aria-hidden="true" />
          <div>
            <p className="text-base font-extrabold text-[#F2F7FF]">
              Replace {quickReplacePrompt.currentDealerName}?
            </p>
            <p className="text-xs text-[#BDD0E2] mt-1">
              {quickReplacePrompt.currentDealerName} Just Scanned In {quickReplacePrompt.secondsAgo}s Ago. Tap Replace To Confirm.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <SatinButton
              variant="primary"
              size="sm"
              onClick={() => seatByCode(quickReplacePrompt.qrCode, { confirmReplace: true, scanSource: quickReplacePrompt.scanSource })}
              style={{ minHeight: 44 }}
              className="text-xs font-bold"
            >
              Replace {quickReplacePrompt.currentDealerName}
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => {
                setQuickReplacePrompt(null);
                startCamera();
              }}
              style={{ minHeight: 44 }}
              className="text-xs font-bold"
            >
              Cancel
            </SatinButton>
          </div>
        </div>
      )}

      {!submitting && !seatedBanner && !rapidFlashBanner && !tableFullBanner && !transferPrompt && !wrongTableAlert && !quickReplacePrompt && (
        <div className="space-y-3">
          {scanning ? (
            <div className="space-y-2.5">
              <div data-camera-scanner="true" className="relative rounded-xl overflow-hidden bg-black border border-[#445E77]">
                <video ref={videoRef} autoPlay playsInline muted className="w-full aspect-[4/3] object-cover" />
                {cameraPaused && (
                  <div
                    data-testid="tablet-camera-resume-overlay"
                    className="absolute inset-0 bg-[#040D18]/85 flex flex-col items-center justify-center gap-2.5 p-4 z-10"
                  >
                    <p className="text-sm font-bold text-[#F2F7FF]">
                      {cameraPauseReason === 'battery'
                        ? 'Camera Paused To Save Battery'
                        : cameraPauseReason === 'other_tab'
                          ? 'Camera In Use By Another Tab'
                          : 'Camera Paused After Screen Wake'}
                    </p>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      onClick={() => startCamera(facingMode)}
                      className="text-xs font-bold px-4 py-2"
                    >
                      Resume Camera
                    </SatinButton>
                  </div>
                )}
                {/* High-contrast dim-room targeting reticle */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="relative w-44 h-44">
                    <span className="absolute top-0 left-0 w-7 h-7 border-t-4 border-l-4 border-[#F2F7FF] rounded-tl-lg" />
                    <span className="absolute top-0 right-0 w-7 h-7 border-t-4 border-r-4 border-[#F2F7FF] rounded-tr-lg" />
                    <span className="absolute bottom-0 left-0 w-7 h-7 border-b-4 border-l-4 border-[#F2F7FF] rounded-bl-lg" />
                    <span className="absolute bottom-0 right-0 w-7 h-7 border-b-4 border-r-4 border-[#F2F7FF] rounded-br-lg" />
                  </div>
                </div>
              </div>
              <p className="text-center text-xs text-[#BDD0E2]">
                Hold Player QR Card Or Dealer Badge In Front Of The Tablet Camera
              </p>
              <div className={`grid ${torchSupported && zoomSupported ? 'grid-cols-2 sm:grid-cols-4' : (torchSupported || zoomSupported) ? 'grid-cols-3' : 'grid-cols-2'} gap-2`}>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const next = facingMode === 'user' ? 'environment' : 'user';
                    setFacingMode(next);
                    setPreferredTabletCameraFacing(next);
                    startCamera(next);
                  }}
                  style={{ minHeight: 44 }}
                  className="inline-flex items-center justify-center gap-1.5 text-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Flip Camera
                </SatinButton>
                {zoomSupported && (
                  <SatinButton
                    variant={zoomLevel > 1 ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={handleToggleZoom}
                    style={{ minHeight: 44 }}
                    className="inline-flex items-center justify-center gap-1.5 text-xs font-bold"
                  >
                    {zoomLevel > 1 ? '1.5x Zoom' : '1x Zoom'}
                  </SatinButton>
                )}
                {torchSupported && (
                  <SatinButton
                    variant={torchOn ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={handleToggleTorch}
                    style={{ minHeight: 44 }}
                    className="inline-flex items-center justify-center gap-1.5 text-xs"
                  >
                    <Flashlight className="w-3.5 h-3.5" aria-hidden="true" /> {torchOn ? 'Light On' : 'Light'}
                  </SatinButton>
                )}
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={stopCamera}
                  style={{ minHeight: 44 }}
                  className="text-xs"
                >
                  Stop Camera
                </SatinButton>
              </div>
            </div>
          ) : cameraPaused ? (
            <div
              data-testid="tablet-camera-resume-overlay"
              className="rounded-xl bg-[#040D18] border border-[#445E77] flex flex-col items-center justify-center gap-2.5 p-6 text-center"
            >
              <p className="text-sm font-bold text-[#F2F7FF]">
                {cameraPauseReason === 'battery'
                  ? 'Camera Paused To Save Battery'
                  : cameraPauseReason === 'other_tab'
                    ? 'Camera In Use By Another Tab'
                    : 'Camera Paused After Screen Wake'}
              </p>
              <SatinButton
                variant="primary"
                size="sm"
                onClick={() => startCamera(facingMode)}
                style={{ minHeight: 44 }}
                className="text-xs font-bold px-4 py-2"
              >
                Resume Camera
              </SatinButton>
            </div>
          ) : (
            <SatinButton
              variant="primary"
              onClick={() => startCamera()}
              style={{ minHeight: 44 }}
              className="w-full py-6 flex flex-col items-center justify-center gap-2"
            >
              <Camera className="w-8 h-8" aria-hidden="true" />
              <span className="text-sm font-bold">
                {cameraFailed ? 'Try Camera Again' : scanIntent === 'dealer' ? 'Open Camera To Scan Dealer' : 'Open Camera To Sit Player'}
              </span>
            </SatinButton>
          )}

          {/* Web NFC Tap Button (Android Chrome) */}
          {nfcSupported && (
            <SatinButton
              variant={nfcListening ? 'primary' : 'secondary'}
              size="md"
              onClick={nfcListening ? stopNfc : startNfcTap}
              style={{ minHeight: 44 }}
              className="w-full py-3 inline-flex items-center justify-center gap-2 text-xs font-bold"
            >
              <Nfc className="w-4 h-4" aria-hidden="true" />
              {nfcListening ? 'Hold NFC Card Near Reader (Tap To Cancel)' : 'Tap NFC Player Card'}
            </SatinButton>
          )}

          <div className="border-t border-[#445E77] pt-3">
            {isJaqkDemoSession && (
              <div
                data-testid="jaqk-tablet-seat-sample-picker"
                className="mb-3 rounded-xl border border-[#1054AE]/70 bg-[#040D18] p-2.5 space-y-2"
              >
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#BDD0E2]">
                  Sample Instant Scan
                </p>
                <SatinButton
                  variant="primary"
                  size="sm"
                  data-testid="jaqk-simulate-tablet-qr-btn"
                  onClick={() =>
                    seatByCode(buildSimulatedMemberQrPayload().code, {
                      scanSource: 'demo_sample',
                      forcePlayer: true,
                    })
                  }
                  style={{ minHeight: 44 }}
                  className="w-full px-3 text-xs font-bold flex items-center justify-center gap-2"
                >
                  <span>Simulate JAQK-00001 Card Scan</span>
                </SatinButton>
                <div className="grid grid-cols-1 gap-1.5">
                  {JAQK_SAMPLE_PLAYER_CARDS.slice(0, 2).map((card, idx) => (
                    <SatinButton
                      key={card.code}
                      variant="secondary"
                      size="sm"
                      data-testid={`jaqk-sample-seat-player-${idx}`}
                      onClick={() => seatByCode(card.code, { scanSource: 'demo_sample', forcePlayer: true })}
                      style={{ minHeight: 44 }}
                      className="w-full px-3 text-xs font-bold flex items-center justify-between gap-2"
                    >
                      <span>{`Seat Sample Player · ${card.label}`}</span>
                      <span className="text-[11px] font-mono text-[#BDD0E2]">{card.cardNumber}</span>
                    </SatinButton>
                  ))}
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    data-testid="jaqk-sample-push-dealer"
                    onClick={() => seatByCode(JAQK_SAMPLE_STAFF_BADGE.code, { scanSource: 'demo_sample' })}
                    style={{ minHeight: 44 }}
                    className="w-full px-3 text-xs font-bold flex items-center justify-between gap-2"
                  >
                    <span>{`Push-In Sample Dealer · ${JAQK_SAMPLE_STAFF_BADGE.label}`}</span>
                    <span className="text-[11px] font-mono text-[#BDD0E2]">{JAQK_SAMPLE_STAFF_BADGE.code}</span>
                  </SatinButton>
                </div>
              </div>
            )}
            <p className="text-xs text-[#BDD0E2] mb-1.5">Or Scan With Reader / Enter Card Code:</p>
            <div className="flex gap-2">
              <input
                ref={codeInputRef}
                type="text"
                aria-label="Card, Member Number Or QR Code"
                autoComplete="off"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    seatByCode((e.currentTarget?.value ?? manualCode).trim());
                  }
                }}
                placeholder="CMD-1996-ABC12345 Or Member / STAFF Card Code"
                className="flex-1 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
              />
              <SatinButton
                variant="primary"
                size="sm"
                onClick={() => seatByCode(manualCode)}
                disabled={!manualCode.trim()}
                style={{ minHeight: 44, minWidth: 44 }}
                className="px-4 text-xs font-bold"
              >
                {isTournament ? 'Verify' : 'Sit'}
              </SatinButton>
            </div>
          </div>
        </div>
      )}
    </SatinDialog>
  );
}
