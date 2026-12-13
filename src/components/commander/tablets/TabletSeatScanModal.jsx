/**
 * Unified Tablet QR / Wedge / Web NFC / Manual "Sit Player" Modal (Wave 4)
 * Lazy-loaded via next/dynamic({ ssr: false }) on /commander/tablet/[tableNumber]
 * so the table tablet First-Load JS stays strictly under budget.
 *
 * Supports all 4 table-side scan inputs cleanly:
 *  1. Live Camera QR scanner (BarcodeDetector + zxing-wasm fallback for iPad Safari)
 *  2. Hardware USB / Bluetooth HID QR wedge scanners (attachWindowHardwareWedge + HARDWARE_SCAN_EVENT)
 *  3. Web NFC tap button (Android Chrome when isWebNfcSupported())
 *  4. Manual card code entry
 *
 * Includes Rapid-Seat Mode ("Rapid Seat: Auto-Next Seat", persisted in sessionStorage):
 * plays a 2-tone WebAudio confirmation chime, flashes a 900ms high-contrast banner,
 * auto-advances to the next open seat, and keeps camera/wedge/NFC hot until full.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Camera, X, RefreshCw, CheckCircle2, AlertTriangle, Loader2, QrCode, Lock, Nfc, Zap,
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
  isMemberCardScan,
} from '../../../lib/commander/hardwareWedge';
import {
  isWebNfcSupported,
  parseCardPayload,
  startNfcScan,
} from '../../../lib/commander/nfcReader';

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

export default function TabletSeatScanModal({
  open,
  tableNumber,
  venueId,
  initialSeat = null,
  initialCode = '',
  openSeats = [],
  mode = 'cash',
  tournamentName = '',
  fetchFn = null,
  onSeated,
  onRequestPair,
  onClose,
}) {
  const [selectedSeat, setSelectedSeat] = useState(initialSeat || openSeats[0] || null);
  const [facingMode, setFacingMode] = useState('user');
  const [scanning, setScanning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [needsPair, setNeedsPair] = useState(false);
  const [seatedBanner, setSeatedBanner] = useState(null);
  const [rapidFlashBanner, setRapidFlashBanner] = useState(null);
  const [tableFullBanner, setTableFullBanner] = useState(false);
  const [rapidSeat, setRapidSeat] = useState(false);
  const [nfcSupported, setNfcSupported] = useState(false);
  const [nfcListening, setNfcListening] = useState(false);

  const mountedRef = useRef(true);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanTimerRef = useRef(null);
  const rapidTimerRef = useRef(null);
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
    if (streamRef.current) {
      try {
        streamRef.current.getTracks().forEach((t) => t.stop());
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
    if (mountedRef.current) setScanning(false);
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

  const seatByCode = useCallback(async (rawCode) => {
    const normalized = parseCardPayload(rawCode) || String(rawCode || '').trim();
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

    try {
      const targetSeatNum = selectedSeatRef.current;
      const hasStaff = Boolean(getStaffSession());
      const hasDeviceCred = Boolean(getDeviceCredential(venueId, tableNumber));
      const defaultFetch = (!hasDeviceCred && hasStaff)
        ? commanderFetch
        : deviceCredentialFetch(venueId, tableNumber);
      const fetchImpl = typeof fetchFn === 'function' ? fetchFn : defaultFetch;

      const res = await fetchImpl('/api/commander/dealer/player-scan-in', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': makeScanIdempotencyKey(),
        },
        body: JSON.stringify({
          qr_code: normalized,
          table_number: parseInt(tableNumber, 10),
          ...(targetSeatNum ? { seat_number: parseInt(targetSeatNum, 10) } : {}),
          ...(venueId ? { venue_id: venueId } : {}),
        }),
      });
      const json = await readJson(res);
      if (!mountedRef.current) return;
      if (res.status === 401 || json?.error?.code === 'AUTH_REQUIRED') {
        setNeedsPair(true);
        setErrorMsg('Pair This Tablet With A Staff PIN To Sit Players By QR Code.');
        return;
      }
      if (!res.ok || !json?.success) {
        setErrorMsg(extractErr(json, 'Could Not Seat Player'));
        return;
      }
      const d = apiData(json);
      const seatNum = Number(d.seat_number || targetSeatNum || 0) || null;
      const playerName = d.player_name || d.entry?.player_name || 'Player';
      playRapidSeatChime();
      setManualCode('');
      broadcastChange('tables');
      if (d.mode === 'tournament' || mode === 'tournament') broadcastChange('tournaments');
      broadcastChange('members');
      onSeated?.(d);

      if (rapidSeatRef.current) {
        const remaining = (Array.isArray(openSeatsRef.current) ? openSeatsRef.current : [])
          .filter((s) => Number(s) !== Number(seatNum));
        const nextSeat = remaining[0] || null;
        setSelectedSeat(nextSeat);
        selectedSeatRef.current = nextSeat;
        setRapidFlashBanner({
          playerName,
          seatNumber: seatNum,
          nextSeat,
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
          seatNumber: seatNum,
          mode: d.mode || mode || 'cash',
          action: d.action || null,
          currentChips: d.current_chips ?? null,
          timeMinutes: d.time_allocated_minutes ?? d.time_minutes ?? null,
        });
      }
    } catch {
      if (mountedRef.current) {
        setErrorMsg('Network Error Seating Player. Please Try Again.');
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
      busyRef.current = false;
    }
  }, [venueId, tableNumber, mode, fetchFn, clearRapidTimer, stopCamera, stopNfc, onSeated]);
  seatByCodeRef.current = seatByCode;

  const scheduleDetect = useCallback(() => {
    if (!streamRef.current) return;
    if (scanTimerRef.current) {
      clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    scanTimerRef.current = setTimeout(async () => {
      if (!streamRef.current) return;
      const videoEl = videoRef.current;
      if (!videoEl || videoEl.readyState < 2 || typeof decoderRef.current !== 'function') {
        scheduleDetect();
        return;
      }
      try {
        const decoded = await decoderRef.current(videoEl);
        if (decoded?.ok && decoded.value) {
          const normalized = parseCardPayload(decoded.value) || String(decoded.value).trim();
          if (normalized) {
            await seatByCodeRef.current?.(normalized);
            return;
          }
        }
      } catch {
        // Keep scanning on transient frame decode errors
      }
      if (streamRef.current) scheduleDetect();
    }, 150);
  }, []);

  const startCamera = useCallback(async (preferredFacing) => {
    const targetFacing = preferredFacing || facingMode;
    stopCamera();
    stopNfc();
    setErrorMsg('');
    setSeatedBanner(null);
    setTableFullBanner(false);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setErrorMsg('Camera Is Unavailable On This Device. Use QR Scanner, NFC, Or Enter Card Code Below.');
      return;
    }
    try {
      let stream = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: targetFacing }, width: { ideal: 640 }, height: { ideal: 480 } },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 } },
        });
      }
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const [{ ensureQrFallbackInstalled }, { decodeQrFromSource }] = await Promise.all([
        import('../../../lib/commander/registerQrFallback'),
        import('../../../lib/commander/qrDecode'),
      ]);
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      ensureQrFallbackInstalled();
      decoderRef.current = decodeQrFromSource;
      streamRef.current = stream;
      setScanning(true);
    } catch {
      stopCamera();
      setErrorMsg('Camera Access Denied. Allow Camera Access Or Enter Card Code Below.');
    }
  }, [facingMode, stopCamera, stopNfc]);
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
        seatByCodeRef.current?.(code);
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
  }, [scanning, scheduleDetect]);

  // Sync seat selection & auto-start camera (or pre-submit initialCode) on open
  useEffect(() => {
    if (!open) {
      clearRapidTimer();
      stopCamera();
      stopNfc();
      setSeatedBanner(null);
      setRapidFlashBanner(null);
      setTableFullBanner(false);
      setErrorMsg('');
      setNeedsPair(false);
      setManualCode('');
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
        clearRapidTimer();
        stopCamera();
        stopNfc();
      };
    }
    startCamera();
    return () => {
      clearRapidTimer();
      stopCamera();
      stopNfc();
    };
  }, [open, initialSeat, initialCode]);

  // Keep selectedSeat valid if openSeats refreshes while the modal is open
  useEffect(() => {
    if (!open) return;
    if (openSeats.length === 0) {
      setSelectedSeat(null);
      return;
    }
    if (!selectedSeat || !openSeats.some((s) => Number(s) === Number(selectedSeat))) {
      setSelectedSeat(openSeats[0]);
    }
  }, [open, openSeats, selectedSeat]);

  // Auto-seat when a Bluetooth/USB scanner without Enter suffix types a structured QR code
  useEffect(() => {
    if (!open || submitting || seatedBanner || rapidFlashBanner) return undefined;
    const trimmed = manualCode.trim();
    if (!trimmed) {
      lastAutoSeatRef.current = '';
      return undefined;
    }
    if (trimmed === lastAutoSeatRef.current) return undefined;
    const parsed = classifyHardwareScan(trimmed);
    if (parsed.kind !== 'member_card' || !parsed.code) return undefined;
    const t = setTimeout(() => {
      lastAutoSeatRef.current = trimmed;
      seatByCodeRef.current?.(parsed.code);
    }, 260);
    return () => clearTimeout(t);
  }, [open, submitting, seatedBanner, rapidFlashBanner, manualCode]);

  // Capture Bluetooth / USB hardware-wedge scans directly on the table tablet
  useEffect(() => {
    if (!open) return undefined;
    const handleParsed = (parsed) => {
      if (!isMemberCardScan(parsed)) return false;
      const code = parsed.code || parsed.raw;
      if (!code) return false;
      seatByCodeRef.current?.(code);
      return true;
    };
    const onHardwareScan = (event) => {
      if (handleParsed(event?.detail)) event.preventDefault();
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    const detach = attachWindowHardwareWedge({ onScan: handleParsed });
    return () => {
      window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
      detach();
    };
  }, [open]);

  if (!open) return null;

  const isTournament = mode === 'tournament';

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
      label={selectedSeat ? `Sit Player - Seat ${selectedSeat}` : 'Sit Player - Scan QR'}
      sheetClassName="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-5 shadow-2xl text-[#F2F7FF]"
    >
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <QrCode className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="text-lg font-bold truncate">
              {selectedSeat ? `Sit Player · Seat ${selectedSeat}` : `Sit Player · Table ${tableNumber}`}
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
          className="p-1.5"
        >
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      {/* Rapid-Seat Mode Toggle */}
      <div className="mb-3 flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[#040D18] border border-[#445E77]">
        <div className="flex items-center gap-2 min-w-0">
          <Zap className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <span className="text-xs font-bold text-[#F2F7FF] truncate">Rapid Seat: Auto-Next Seat</span>
        </div>
        <SatinChip
          selected={rapidSeat}
          onClick={toggleRapidSeat}
          aria-label="Toggle Rapid Seat Auto-Next Seat"
          className="px-3 py-1 text-xs font-extrabold shrink-0"
        >
          {rapidSeat ? 'On' : 'Off'}
        </SatinChip>
      </div>

      {/* Seat Picker Pills */}
      {openSeats.length > 0 && (
        <div className="mb-3">
          <p className="text-xs font-semibold text-[#BDD0E2] mb-1.5">Target Open Seat</p>
          <div className="flex flex-wrap gap-1.5">
            {openSeats.map((seatNum) => (
              <SatinButton
                key={seatNum}
                variant={Number(selectedSeat) === Number(seatNum) ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setSelectedSeat(seatNum)}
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
            {isTournament ? 'Verifying Card & Registering Player...' : 'Verifying Card & Seating Player...'}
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
              ? `Advancing To Seat ${rapidFlashBanner.nextSeat}...`
              : 'Table Full - Stopping Scanner'}
          </p>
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
            className="w-full text-xs font-bold"
          >
            Done
          </SatinButton>
        </div>
      )}

      {seatedBanner && !submitting && !rapidFlashBanner && (
        <div role="status" className="mb-4 p-4 rounded-xl bg-[#1054AE]/20 border border-[#1054AE] text-center space-y-3">
          <CheckCircle2 className="w-10 h-10 text-[#F2F7FF] mx-auto" aria-hidden="true" />
          <div>
            <p className="text-base font-bold text-[#F2F7FF]">
              {seatedBanner.playerName} {seatedBanner.mode === 'tournament' ? 'Registered & Verified' : 'Seated'}
            </p>
            <p className="text-xs text-[#BDD0E2]">
              Table {tableNumber}{seatedBanner.seatNumber ? ` · Seat ${seatedBanner.seatNumber}` : ''}
              {seatedBanner.currentChips ? ` · ${Number(seatedBanner.currentChips).toLocaleString()} Chips` : ''}
              {!seatedBanner.currentChips && seatedBanner.timeMinutes ? ` · ${seatedBanner.timeMinutes} Min` : ''}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <SatinButton
              variant="primary"
              size="sm"
              onClick={() => {
                const remaining = openSeats.filter((s) => Number(s) !== Number(seatedBanner.seatNumber));
                setSelectedSeat(remaining[0] || null);
                startCamera();
              }}
              className="text-xs font-bold"
            >
              Sit Another Player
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
              className="text-xs font-bold"
            >
              Done
            </SatinButton>
          </div>
        </div>
      )}

      {!submitting && !seatedBanner && !rapidFlashBanner && !tableFullBanner && (
        <div className="space-y-3">
          {scanning ? (
            <div className="space-y-2.5">
              <div className="relative rounded-xl overflow-hidden bg-black border border-[#445E77]">
                <video ref={videoRef} autoPlay playsInline muted className="w-full aspect-[4/3] object-cover" />
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-44 h-44 border-2 border-[#1054AE] rounded-xl" />
                </div>
              </div>
              <p className="text-center text-xs text-[#BDD0E2]">
                Hold Player Member QR Code In Front Of The Tablet Camera
              </p>
              <div className="grid grid-cols-2 gap-2">
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const next = facingMode === 'user' ? 'environment' : 'user';
                    setFacingMode(next);
                    startCamera(next);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 text-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Flip Camera
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={stopCamera}
                  className="text-xs"
                >
                  Stop Camera
                </SatinButton>
              </div>
            </div>
          ) : (
            <SatinButton
              variant="primary"
              onClick={() => startCamera()}
              className="w-full py-6 flex flex-col items-center justify-center gap-2"
            >
              <Camera className="w-8 h-8" aria-hidden="true" />
              <span className="text-sm font-bold">Open Camera To Sit Player</span>
            </SatinButton>
          )}

          {/* Web NFC Tap Button (Android Chrome) */}
          {nfcSupported && (
            <SatinButton
              variant={nfcListening ? 'primary' : 'secondary'}
              size="md"
              onClick={nfcListening ? stopNfc : startNfcTap}
              className="w-full py-3 inline-flex items-center justify-center gap-2 text-xs font-bold"
            >
              <Nfc className="w-4 h-4" aria-hidden="true" />
              {nfcListening ? 'Hold NFC Card Near Reader (Tap To Cancel)' : 'Tap NFC Player Card'}
            </SatinButton>
          )}

          <div className="border-t border-[#445E77] pt-3">
            <p className="text-xs text-[#BDD0E2] mb-1.5">Or Scan With Reader / Enter Card Code:</p>
            <div className="flex gap-2">
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    seatByCode((e.currentTarget?.value ?? manualCode).trim());
                  }
                }}
                placeholder="CMD-1996-ABC12345 Or Member #"
                className="flex-1 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
              />
              <SatinButton
                variant="primary"
                size="sm"
                onClick={() => seatByCode(manualCode)}
                disabled={!manualCode.trim()}
                className="px-4 text-xs font-bold"
              >
                Sit
              </SatinButton>
            </div>
          </div>
        </div>
      )}
    </SatinDialog>
  );
}
