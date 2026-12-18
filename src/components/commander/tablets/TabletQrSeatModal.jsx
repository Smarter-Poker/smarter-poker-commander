/**
 * Lazy-Loaded Unified Player QR Scan-In Modal for Table Tablets
 *
 * Loaded via `next/dynamic(..., { ssr: false })` on `/commander/tablet/[tableNumber]`
 * so First-Load JS stays well within the route bundle budget.
 *
 * Supports all 4 table-side scan inputs cleanly:
 *  1. Live Camera QR scanner (qrDecode + zxing-wasm fallback, front/back toggle, leak-free track cleanup)
 *  2. Hardware USB/Bluetooth QR Wedge listener (HARDWARE_SCAN_EVENT)
 *  3. Web NFC tap button (Android Chrome when isWebNfcSupported())
 *  4. Manual Member / QR Code entry form
 *
 * Submits to `POST /api/commander/dealer/player-scan-in` with `X-Idempotency-Key`
 * in both Cash and Tournament modes.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Camera,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Nfc,
  QrCode,
  RefreshCw,
  X,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import { apiData, apiError } from '../../../lib/commander/apiShape';
import { HARDWARE_SCAN_EVENT } from '../../../lib/commander/hardwareWedge';
import { isWebNfcSupported, parseCardPayload, startNfcScan } from '../../../lib/commander/nfcReader';

function makeIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `scan_in_${crypto.randomUUID()}`;
  }
  return `scan_in_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function resolveScanInOutcomeLabel(mode, resultData = {}) {
  const isTournament = mode === 'tournament' || Boolean(resultData?.is_tournament_player || resultData?.entry);
  if (isTournament) {
    const action = String(resultData?.action || '').toLowerCase();
    if (resultData?.already_registered || action === 'verified' || action === 'verify') {
      return 'Verified Active';
    }
    return 'Registered & Verified';
  }
  return 'Seated';
}

export default function TabletQrSeatModal({
  open = false,
  onClose,
  mode = 'cash',
  tableNumber,
  seatNumber = null,
  maxSeats = 9,
  occupiedSeats = [],
  venueId = '',
  tournamentName = '',
  initialCode = '',
  fetchFn = null,
  onSuccess = null,
}) {
  const isTournament = mode === 'tournament';
  const safeMaxSeats = Math.max(2, Math.min(12, Number(maxSeats) || 9));
  const occupiedSet = new Set((Array.isArray(occupiedSeats) ? occupiedSeats : []).map((s) => Number(s)));
  const openSeatNumbers = Array.from({ length: safeMaxSeats }, (_, i) => i + 1).filter((n) => !occupiedSet.has(n));

  const [selectedSeat, setSelectedSeat] = useState(() => {
    const requested = Number(seatNumber);
    if (Number.isInteger(requested) && requested >= 1 && requested <= safeMaxSeats) return requested;
    return openSeatNumbers[0] || 1;
  });
  const [manualCode, setManualCode] = useState('');
  const [cameraActive, setCameraActive] = useState(false);
  const [facingMode, setFacingMode] = useState('environment');
  const [nfcSupported, setNfcSupported] = useState(false);
  const [nfcListening, setNfcListening] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [result, setResult] = useState(null);

  const mountedRef = useRef(true);
  const cameraSessionRef = useRef(0);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanTimerRef = useRef(null);
  const decoderRef = useRef(null);
  const stopNfcRef = useRef(null);
  const submittingRef = useRef(false);
  const autoSubmittedCodeRef = useRef('');
  const selectedSeatRef = useRef(selectedSeat);
  selectedSeatRef.current = selectedSeat;

  const stopCamera = useCallback(() => {
    cameraSessionRef.current += 1;
    if (scanTimerRef.current) {
      clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      try {
        streamRef.current.getTracks().forEach((track) => track.stop());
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
    if (mountedRef.current) setCameraActive(false);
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

  useEffect(() => {
    mountedRef.current = true;
    setNfcSupported(isWebNfcSupported());
    return () => {
      mountedRef.current = false;
      stopCamera();
      stopNfc();
    };
  }, [stopCamera, stopNfc]);

  useEffect(() => {
    if (!open) {
      stopCamera();
      stopNfc();
      setErrorText('');
      setResult(null);
      setManualCode('');
      autoSubmittedCodeRef.current = '';
      return;
    }
    const requested = Number(seatNumber);
    if (Number.isInteger(requested) && requested >= 1 && requested <= safeMaxSeats) {
      setSelectedSeat(requested);
    } else if (openSeatNumbers.length > 0) {
      setSelectedSeat(openSeatNumbers[0]);
    }
    setErrorText('');
    setResult(null);
  }, [open, seatNumber, safeMaxSeats, stopCamera, stopNfc]);

  const submitScanCode = useCallback(async (rawCode, seatOverride = null) => {
    const normalized = parseCardPayload(rawCode) || String(rawCode || '').trim();
    if (!normalized) {
      setErrorText('Enter Or Scan A Valid Player QR Code.');
      return;
    }
    if (submittingRef.current) return;

    const targetSeat = Number(seatOverride ?? selectedSeatRef.current);
    if (!Number.isInteger(targetSeat) || targetSeat < 1) {
      setErrorText('Select An Open Seat Before Scanning.');
      return;
    }

    stopCamera();
    stopNfc();
    submittingRef.current = true;
    setSubmitting(true);
    setErrorText('');
    setResult(null);
    setManualCode(normalized);

    try {
      const send = typeof fetchFn === 'function' ? fetchFn : (...args) => fetch(...args);
      const res = await send('/api/commander/dealer/player-scan-in', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': makeIdempotencyKey(),
        },
        body: JSON.stringify({
          qr_code: normalized,
          table_number: parseInt(tableNumber, 10),
          seat_number: targetSeat,
          venue_id: venueId || undefined,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!mountedRef.current) return;
      if (!res.ok || !json?.success) {
        setErrorText(apiError(json, 'Player Scan-In Failed. Try Again.'));
        return;
      }
      const d = apiData(json);
      const outcomeLabel = resolveScanInOutcomeLabel(mode, d);
      const playerName =
        d.player_name
        || d.entry?.player_name
        || d.session?.player_name
        || [d.member?.first_name, d.member?.last_name].filter(Boolean).join(' ')
        || 'Player';
      const seatedAt = Number(d.seat_number || d.entry?.seat_number || d.session?.seat_number || targetSeat);
      const chips = d.current_chips ?? d.entry?.current_chips ?? null;
      const timeMin = d.time_minutes ?? d.time_balance_minutes ?? d.session?.time_allocated_minutes ?? null;

      const summary = {
        outcomeLabel,
        playerName,
        seatNumber: seatedAt,
        chips: chips !== null && chips !== undefined ? Number(chips) : null,
        timeMinutes: timeMin !== null && timeMin !== undefined ? Number(timeMin) : null,
        raw: d,
      };
      setResult(summary);
      if (typeof onSuccess === 'function') {
        onSuccess(summary);
      }
    } catch {
      if (mountedRef.current) {
        setErrorText('Connection Error - Please Try Again.');
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }, [fetchFn, mode, onSuccess, stopCamera, stopNfc, tableNumber, venueId]);

  const submitScanCodeRef = useRef(submitScanCode);
  submitScanCodeRef.current = submitScanCode;

  // Auto-submit when opened by a hardware wedge scan from TabletFloorToolsBar
  useEffect(() => {
    if (!open || !initialCode) return;
    const trimmed = String(initialCode).trim();
    if (!trimmed || autoSubmittedCodeRef.current === trimmed) return;
    autoSubmittedCodeRef.current = trimmed;
    setManualCode(trimmed);
    submitScanCodeRef.current(trimmed);
  }, [open, initialCode]);

  // Hardware USB/Bluetooth QR wedge listener while modal is open
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const onHardwareScan = (event) => {
      const parsed = event?.detail;
      if (!parsed) return;
      if (parsed.kind !== 'member_card' && parsed.kind !== 'barcode_id' && parsed.kind !== 'raw_scan') return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      submitScanCodeRef.current(code);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [open]);

  const startCamera = useCallback(async (requestedFacing = facingMode) => {
    stopCamera();
    stopNfc();
    setErrorText('');
    setResult(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setErrorText('Camera Access Is Unavailable On This Device. Enter QR Code Below.');
      return;
    }

    const sessionId = ++cameraSessionRef.current;

    const scheduleDetect = () => {
      if (!mountedRef.current || sessionId !== cameraSessionRef.current) return;
      if (!videoRef.current || !streamRef.current) return;
      if (videoRef.current.readyState < 2 || typeof decoderRef.current !== 'function') {
        scanTimerRef.current = setTimeout(scheduleDetect, 140);
        return;
      }
      decoderRef.current(videoRef.current)
        .then((decoded) => {
          if (!mountedRef.current || sessionId !== cameraSessionRef.current) return;
          const rawValue = decoded?.ok ? decoded.value : '';
          if (rawValue) {
            const normalized = parseCardPayload(rawValue) || String(rawValue).trim();
            if (normalized) {
              submitScanCodeRef.current(normalized);
              return;
            }
          }
          if (streamRef.current && sessionId === cameraSessionRef.current) {
            scanTimerRef.current = setTimeout(scheduleDetect, 140);
          }
        })
        .catch(() => {
          if (mountedRef.current && streamRef.current && sessionId === cameraSessionRef.current) {
            scanTimerRef.current = setTimeout(scheduleDetect, 180);
          }
        });
    };

    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: requestedFacing }, width: { ideal: 640 }, height: { ideal: 480 } },
        });
      } catch {
        const fallbackFacing = requestedFacing === 'environment' ? 'user' : 'environment';
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: fallbackFacing, width: { ideal: 640 }, height: { ideal: 480 } },
        });
      }

      // Guard against unmount or modal dismissal while getUserMedia was pending
      if (!mountedRef.current || sessionId !== cameraSessionRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      const [{ ensureQrFallbackInstalled }, { decodeQrFromSource }] = await Promise.all([
        import('../../../lib/commander/registerQrFallback'),
        import('../../../lib/commander/qrDecode'),
      ]);

      if (!mountedRef.current || sessionId !== cameraSessionRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        return;
      }

      ensureQrFallbackInstalled();
      decoderRef.current = decodeQrFromSource;
      setCameraActive(true);

      // Attach stream once <video> mounts
      requestAnimationFrame(() => {
        if (!mountedRef.current || sessionId !== cameraSessionRef.current) return;
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          const playRes = videoRef.current.play?.();
          if (playRes && typeof playRes.catch === 'function') playRes.catch(() => {});
          scheduleDetect();
        }
      });
    } catch {
      if (mountedRef.current && sessionId === cameraSessionRef.current) {
        setErrorText('Camera Access Denied. Use Hardware Scanner, NFC, Or Manual Entry Below.');
      }
    }
  }, [facingMode, stopCamera, stopNfc]);

  const handleToggleCameraFacing = () => {
    const nextFacing = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextFacing);
    if (cameraActive) {
      startCamera(nextFacing);
    }
  };

  const handleStartNfc = () => {
    if (!isWebNfcSupported()) {
      setErrorText('NFC Card Reading Is Not Supported On This Device.');
      return;
    }
    stopCamera();
    stopNfc();
    setErrorText('');
    setResult(null);
    setNfcListening(true);
    stopNfcRef.current = startNfcScan(
      (code) => {
        stopNfc();
        submitScanCodeRef.current(code);
      },
      (err) => {
        if (mountedRef.current) {
          setNfcListening(false);
          setErrorText(err?.message || 'NFC Scan Failed. Try Again Or Enter Code Manually.');
        }
      }
    );
  };

  const handleClose = () => {
    stopCamera();
    stopNfc();
    onClose?.();
  };

  const handleScanNext = () => {
    const remainingOpen = openSeatNumbers.filter((n) => n !== result?.seatNumber);
    if (remainingOpen.length > 0) {
      setSelectedSeat(remainingOpen[0]);
    }
    setResult(null);
    setErrorText('');
    setManualCode('');
  };

  const modalTitle = isTournament
    ? 'Scan Player QR - Register, Seat & Verify'
    : 'Scan Player QR - Seat & Start Cash Session';

  return (
    <SatinDialog
      id="tablet-qr-seat"
      open={open}
      onDismiss={handleClose}
      label={modalTitle}
      tone="info"
      sheetClassName="w-full max-w-md rounded-2xl border border-[#445E77] p-5 space-y-4"
      style={{ background: '#0A1829', color: '#F2F7FF', maxHeight: '90vh', overflowY: 'auto' }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <QrCode size={18} color="#1054AE" aria-hidden="true" />
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
              {modalTitle}
            </h3>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: '#BDD0E2' }}>
            Table {tableNumber}{selectedSeat ? ` · Seat ${selectedSeat}` : ''}
            {isTournament && tournamentName ? ` · ${tournamentName}` : ''}
          </p>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={handleClose}
          aria-label="Close Player QR Scanner"
          style={{ padding: 6, minWidth: 34, minHeight: 34 }}
        >
          <X size={16} />
        </SatinButton>
      </div>

      {/* Seat Selector */}
      <div>
        <div style={{ fontSize: 11, fontWeight: 700, color: '#BDD0E2', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 }}>
          Target Seat
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {Array.from({ length: safeMaxSeats }, (_, i) => i + 1).map((n) => {
            const taken = occupiedSet.has(n) && n !== Number(seatNumber);
            return (
              <SatinChip
                key={n}
                selected={selectedSeat === n}
                disabled={taken || submitting}
                onClick={() => setSelectedSeat(n)}
                style={{
                  padding: '5px 10px',
                  fontSize: 12,
                  fontWeight: 800,
                  opacity: taken ? 0.35 : 1,
                }}
              >
                S{n}
              </SatinChip>
            );
          })}
        </div>
      </div>

      {/* Error Banner */}
      {errorText && (
        <div
          role="alert"
          style={{
            padding: '10px 12px',
            borderRadius: 12,
            background: 'rgba(239,68,68,0.16)',
            border: '1px solid #EF4444',
            color: '#FCA5A5',
            fontSize: 13,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <AlertCircle size={16} color="#EF4444" aria-hidden="true" style={{ flexShrink: 0 }} />
          <span>{errorText}</span>
        </div>
      )}

      {/* Success Banner */}
      {result && (
        <div
          role="status"
          data-testid="tablet-qr-seat-success"
          style={{
            padding: '14px',
            borderRadius: 14,
            background: 'rgba(16,84,174,0.18)',
            border: '1px solid #1054AE',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <CheckCircle2 size={20} color="#F2F7FF" aria-hidden="true" />
            <span style={{ fontSize: 13, fontWeight: 900, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: 0.6 }}>
              {result.outcomeLabel}
            </span>
          </div>
          <div style={{ fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
            {result.playerName} · Seat {result.seatNumber}
          </div>
          <div style={{ fontSize: 12, color: '#BDD0E2', fontWeight: 600 }}>
            {result.chips !== null && result.chips > 0
              ? `Starting Stack: ${result.chips.toLocaleString()} Chips`
              : result.timeMinutes !== null && result.timeMinutes > 0
                ? `Cash Session Time: ${result.timeMinutes} Min`
                : isTournament
                  ? 'Verified Active In Tournament'
                  : 'Seated At Table'}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <SatinButton variant="primary" size="md" onClick={handleScanNext} style={{ flex: 1 }}>
              Scan Next Player
            </SatinButton>
            <SatinButton variant="secondary" size="md" onClick={handleClose} style={{ flex: 1 }}>
              Done
            </SatinButton>
          </div>
        </div>
      )}

      {/* Loading Indicator */}
      {submitting && (
        <div style={{ padding: '20px 0', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
          <Loader2 size={28} color="#F2F7FF" className="animate-spin" />
          <span style={{ fontSize: 13, fontWeight: 700, color: '#BDD0E2' }}>
            {isTournament ? 'Registering, Seating & Verifying Player...' : 'Seating Player & Starting Cash Session...'}
          </span>
        </div>
      )}

      {/* Scanner Controls */}
      {!submitting && !result && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* 1. Live Camera QR Scanner */}
          {cameraActive ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ position: 'relative', borderRadius: 12, overflow: 'hidden', background: '#000' }}>
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', display: 'block' }}
                />
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    pointerEvents: 'none',
                  }}
                >
                  <div style={{ width: 176, height: 176, border: '2px solid #1054AE', borderRadius: 14 }} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <SatinButton variant="secondary" size="sm" onClick={handleToggleCameraFacing} style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                  <RefreshCw size={14} /> {facingMode === 'environment' ? 'Front Camera' : 'Rear Camera'}
                </SatinButton>
                <SatinButton variant="secondary" size="sm" onClick={stopCamera} style={{ flex: 1 }}>
                  Stop Camera
                </SatinButton>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 8 }}>
              <SatinButton
                variant="primary"
                size="md"
                onClick={() => startCamera(facingMode)}
                style={{ flex: 1, minHeight: 46, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
              >
                <Camera size={18} /> Open Camera Scanner
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="md"
                onClick={handleToggleCameraFacing}
                aria-label="Toggle Front Or Rear Camera"
                title={facingMode === 'environment' ? 'Using Rear Camera' : 'Using Front Camera'}
                style={{ minHeight: 46, padding: '0 12px' }}
              >
                <RefreshCw size={16} />
              </SatinButton>
            </div>
          )}

          {/* 2. Web NFC Tap Button (Android Chrome) */}
          {nfcSupported && (
            <SatinButton
              variant="secondary"
              size="md"
              onClick={nfcListening ? stopNfc : handleStartNfc}
              style={{ width: '100%', minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
            >
              <Nfc size={17} />
              {nfcListening ? 'Hold NFC Card Near Reader (Tap To Cancel)' : 'Tap NFC Player Card'}
            </SatinButton>
          )}

          {/* 3. Hardware Scanner Hint */}
          <div style={{ fontSize: 11, fontWeight: 600, color: '#9FB3C8', textAlign: 'center' }}>
            USB / Bluetooth QR Wedge Scanner Ready Anytime
          </div>

          {/* 4. Manual Member / QR Code Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitScanCode(manualCode);
            }}
            style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid #2A4560', paddingTop: 12 }}
          >
            <label htmlFor="tablet-qr-manual-input" style={{ fontSize: 12, fontWeight: 700, color: '#BDD0E2' }}>
              Manual Member / QR Code
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                id="tablet-qr-manual-input"
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="CMD-1996-AB12CD34 Or Member Number"
                style={{
                  flex: 1, minWidth: 0,
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: '#040D18',
                  border: '1px solid #445E77',
                  color: '#F2F7FF',
                  fontSize: 14,
                }}
              />
              <SatinButton
                variant="primary"
                type="submit"
                disabled={!manualCode.trim() || submitting}
                style={{ minHeight: 42, padding: '0 16px' }}
              >
                {isTournament ? 'Register & Seat' : 'Seat Player'}
              </SatinButton>
            </div>
          </form>
        </div>
      )}
    </SatinDialog>
  );
}
