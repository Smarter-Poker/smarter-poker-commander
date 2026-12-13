/**
 * Tablet Camera QR "Sit Player" Modal
 * Lazy-loaded via next/dynamic({ ssr: false }) on /commander/tablet/[tableNumber]
 * so the table tablet First-Load JS stays strictly under budget.
 *
 * Opens the tablet camera immediately (cross-browser BarcodeDetector + zxing-wasm
 * fallback for iPad Safari), reads the player's member QR card, and seats them
 * at the chosen open seat via POST /api/commander/dealer/player-scan-in using the
 * tablet's paired device credential (or signed-in staff session).
 *
 * Also supports Flip Camera (front/back), Bluetooth/USB keyboard-wedge scanners,
 * and manual card code entry.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Camera, X, RefreshCw, CheckCircle2, AlertTriangle, Loader2, QrCode, Lock,
} from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { deviceCredentialFetch, getDeviceCredential } from '../../../lib/commander/deviceCredentialClient';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { playSuccess } from '../../../lib/commander/soundEngine';
import { attachWindowHardwareWedge, classifyHardwareScan, isMemberCardScan } from '../../../lib/commander/hardwareWedge';
import { parseCardPayload } from '../../../lib/commander/nfcReader';

function extractErr(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export default function TabletSeatScanModal({
  open,
  tableNumber,
  venueId,
  initialSeat = null,
  openSeats = [],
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

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanTimerRef = useRef(null);
  const decoderRef = useRef(null);
  const busyRef = useRef(false);
  const seatByCodeRef = useRef(null);
  const lastAutoSeatRef = useRef('');

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current) {
      clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setScanning(false);
  }, []);

  const seatByCode = useCallback(async (rawCode) => {
    const normalized = parseCardPayload(rawCode) || String(rawCode || '').trim();
    if (!normalized || busyRef.current) return;
    busyRef.current = true;
    stopCamera();
    setSubmitting(true);
    setErrorMsg('');
    setNeedsPair(false);
    setSeatedBanner(null);

    try {
      const hasStaff = Boolean(getStaffSession());
      const hasDeviceCred = Boolean(getDeviceCredential(venueId, tableNumber));
      const fetchImpl = (!hasDeviceCred && hasStaff)
        ? commanderFetch
        : deviceCredentialFetch(venueId, tableNumber);

      const res = await fetchImpl('/api/commander/dealer/player-scan-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qr_code: normalized,
          table_number: parseInt(tableNumber, 10),
          ...(selectedSeat ? { seat_number: parseInt(selectedSeat, 10) } : {}),
          ...(venueId ? { venue_id: venueId } : {}),
        }),
      });
      const json = await readJson(res);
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
      const seatNum = d.seat_number || selectedSeat;
      const playerName = d.player_name || 'Player';
      playSuccess();
      setSeatedBanner({
        playerName,
        seatNumber: seatNum,
        mode: d.mode || 'cash',
        action: d.action || null,
        currentChips: d.current_chips ?? null,
        timeMinutes: d.time_allocated_minutes ?? d.time_minutes ?? null,
      });
      setManualCode('');
      broadcastChange('tables');
      if (d.mode === 'tournament') broadcastChange('tournaments');
      broadcastChange('members');
      onSeated?.(d);
    } catch {
      setErrorMsg('Network Error Seating Player. Please Try Again.');
    } finally {
      setSubmitting(false);
      busyRef.current = false;
    }
  }, [venueId, tableNumber, selectedSeat, stopCamera, onSeated]);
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
    setErrorMsg('');
    setSeatedBanner(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setErrorMsg('Camera Is Unavailable On This Device. Use QR Scanner Or Enter Card Code Below.');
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
      const [{ ensureQrFallbackInstalled }, { decodeQrFromSource }] = await Promise.all([
        import('../../../lib/commander/registerQrFallback'),
        import('../../../lib/commander/qrDecode'),
      ]);
      ensureQrFallbackInstalled();
      decoderRef.current = decodeQrFromSource;
      streamRef.current = stream;
      setScanning(true);
    } catch {
      stopCamera();
      setErrorMsg('Camera Access Denied. Allow Camera Access Or Enter Card Code Below.');
    }
  }, [facingMode, stopCamera]);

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

  // Sync seat selection & auto-start camera on open
  useEffect(() => {
    if (!open) {
      stopCamera();
      setSeatedBanner(null);
      setErrorMsg('');
      setNeedsPair(false);
      return undefined;
    }
    setSelectedSeat(initialSeat || openSeats[0] || null);
    startCamera();
    return () => stopCamera();
  }, [open, initialSeat]);

  // Keep selectedSeat valid if openSeats refreshes while the modal is open
  useEffect(() => {
    if (!open || openSeats.length === 0) return;
    if (!selectedSeat || !openSeats.some((s) => Number(s) === Number(selectedSeat))) {
      setSelectedSeat(openSeats[0]);
    }
  }, [open, openSeats, selectedSeat]);

  // Auto-seat when a Bluetooth/USB scanner without Enter suffix types a structured QR code
  useEffect(() => {
    if (!open || submitting || seatedBanner) return undefined;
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
  }, [open, submitting, seatedBanner, manualCode]);

  // Capture Bluetooth / USB hardware-wedge scans directly on the table tablet
  useEffect(() => {
    if (!open) return undefined;
    const detach = attachWindowHardwareWedge({
      onScan: (parsed) => {
        if (!isMemberCardScan(parsed)) return;
        const code = parsed.code || parsed.raw;
        if (code) seatByCodeRef.current?.(code);
      },
    });
    return () => detach();
  }, [open]);

  if (!open) return null;

  return (
    <SatinDialog
      id="tablet-seat-scan-modal"
      open={open}
      onDismiss={() => {
        stopCamera();
        onClose?.();
      }}
      label={selectedSeat ? `Sit Player - Seat ${selectedSeat}` : 'Sit Player - Scan QR'}
      sheetClassName="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-5 shadow-2xl text-[#F2F7FF]"
    >
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <QrCode className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          <h3 className="text-lg font-bold">
            {selectedSeat ? `Sit Player · Seat ${selectedSeat}` : `Sit Player · Table ${tableNumber}`}
          </h3>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => {
            stopCamera();
            onClose?.();
          }}
          aria-label="Close Sit Player Scanner"
          className="p-1.5"
        >
          <X className="w-4 h-4" />
        </SatinButton>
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
                stopCamera();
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
          <p className="text-sm font-semibold text-[#BDD0E2]">Verifying Card &amp; Seating Player...</p>
        </div>
      )}

      {seatedBanner && !submitting && (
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
                stopCamera();
                onClose?.();
              }}
              className="text-xs font-bold"
            >
              Done
            </SatinButton>
          </div>
        </div>
      )}

      {!submitting && !seatedBanner && (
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
