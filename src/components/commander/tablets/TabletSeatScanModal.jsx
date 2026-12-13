/**
 * Tablet Camera QR "Sit Player" Modal
 * Lazy-loaded via next/dynamic({ ssr: false }) on /commander/tablet/[tableNumber]
 * so the table tablet First-Load JS stays strictly under budget.
 *
 * Features:
 *  - Cross-browser camera QR decode (BarcodeDetector + zxing-wasm fallback for iPad Safari)
 *  - Preferred Camera Memory (front/rear persisted in localStorage per tablet)
 *  - Low-Light Torch Toggle (when supported by tablet camera) + high-contrast corner reticle
 *  - Screen Wake Lock + visibilitychange safe camera reclaim so iOS Safari never freezes
 *  - Continuous Rapid-Seat Mode: auto-advances to next open seat and keeps camera live
 *  - 1-Tap Table-to-Table Transfer (Move From Table X Seat Y -> Here) preserving time clock
 *  - Seated-Player Quick Actions when scanning an already-seated player at this table
 *  - Dealer Badge QR (STAFF-...) scan logs dealer down via POST /api/commander/tables/dealer-scan
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Camera, X, RefreshCw, CheckCircle2, AlertTriangle, Loader2, QrCode, Lock,
  ArrowRightLeft, Flashlight, Zap, Clock, LogOut,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import { deviceCredentialFetch, getDeviceCredential } from '../../../lib/commander/deviceCredentialClient';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import {
  attachWindowHardwareWedge,
  classifyHardwareScan,
  isMemberCardScan,
  isStaffBadgeScan,
} from '../../../lib/commander/hardwareWedge';
import {
  getPreferredTabletCameraFacing,
  playScanTone,
  recordScanTelemetry,
  setPreferredTabletCameraFacing,
} from '../../../lib/commander/scanFeedback';
import { parseCardPayload } from '../../../lib/commander/nfcReader';
import {
  enqueuePendingAction,
  isNetworkWriteError,
  listPendingActions,
  removePendingAction,
  retryPendingAction,
} from '../../../lib/commander/offlineActionQueue';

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
  const [facingMode, setFacingMode] = useState(() => getPreferredTabletCameraFacing('user'));
  const [rapidMode, setRapidMode] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [wrongTableAlert, setWrongTableAlert] = useState(null);
  const [queuedScans, setQueuedScans] = useState([]);
  const [retryingQueue, setRetryingQueue] = useState(false);

  const refreshQueuedScans = useCallback(() => {
    if (!venueId) {
      setQueuedScans([]);
      return;
    }
    const items = listPendingActions(venueId).filter(
      (it) => it?.url === '/api/commander/dealer/player-scan-in' && Number(it?.body?.table_number) === Number(tableNumber)
    );
    setQueuedScans(items);
  }, [venueId, tableNumber]);

  useEffect(() => {
    if (open) refreshQueuedScans();
  }, [open, refreshQueuedScans]);
  const [scanning, setScanning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [needsPair, setNeedsPair] = useState(false);
  const [seatedBanner, setSeatedBanner] = useState(null);
  const [transferPrompt, setTransferPrompt] = useState(null);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanTimerRef = useRef(null);
  const rapidTimerRef = useRef(null);
  const wakeLockRef = useRef(null);
  const decoderRef = useRef(null);
  const busyRef = useRef(false);
  const seatByCodeRef = useRef(null);
  const openSeatsRef = useRef(openSeats);
  openSeatsRef.current = openSeats;
  const rapidModeRef = useRef(rapidMode);
  rapidModeRef.current = rapidMode;
  const lastAutoSeatRef = useRef('');

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current) {
      clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (rapidTimerRef.current) {
      clearTimeout(rapidTimerRef.current);
      rapidTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
    setScanning(false);
  }, []);

  const getFetchImpl = useCallback(() => {
    const hasStaff = Boolean(getStaffSession());
    const hasDeviceCred = Boolean(getDeviceCredential(venueId, tableNumber));
    return (!hasDeviceCred && hasStaff)
      ? commanderFetch
      : deviceCredentialFetch(venueId, tableNumber);
  }, [venueId, tableNumber]);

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
    setTransferPrompt(null);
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
      const videoTrack = stream.getVideoTracks?.()[0];
      const caps = typeof videoTrack?.getCapabilities === 'function' ? videoTrack.getCapabilities() : null;
      setTorchSupported(Boolean(caps && caps.torch));
      setTorchOn(false);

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

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const seatByCode = useCallback(async (rawCode, { moveExisting = false } = {}) => {
    const normalized = parseCardPayload(rawCode) || String(rawCode || '').trim();
    if (!normalized || busyRef.current) return;
    busyRef.current = true;
    stopCamera();
    setSubmitting(true);
    setErrorMsg('');
    setNeedsPair(false);
    setSeatedBanner(null);
    setTransferPrompt(null);

    try {
      const fetchImpl = getFetchImpl();

      // Dealer Badge QR Scan (STAFF-...) logs dealer down cleanly at this table
      const classified = classifyHardwareScan(normalized);
      if (isStaffBadgeScan(classified) && !moveExisting) {
        const res = await fetchImpl('/api/commander/tables/dealer-scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            qr_code: normalized,
            table_number: parseInt(tableNumber, 10),
            ...(venueId ? { venue_id: venueId } : {}),
          }),
        });
        const json = await readJson(res);
        if (!res.ok || !json?.success) {
          playScanTone('error');
          setErrorMsg(extractErr(json, 'Could Not Scan Dealer Badge'));
          return;
        }
        const d = apiData(json);
        playScanTone('success');
        setSeatedBanner({
          isDealer: true,
          playerName: d.dealer_name || 'Dealer',
          seatNumber: null,
          subtitle: `Dealer Scanned Into Table ${d.table_number || tableNumber}`,
        });
        setManualCode('');
        broadcastChange('dealers');
        broadcastChange('tables');
        onSeated?.(d);
        return;
      }

      const idemKey = `scanin_${tableNumber}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const scanPayload = {
        qr_code: normalized,
        table_number: parseInt(tableNumber, 10),
        ...(selectedSeat ? { seat_number: parseInt(selectedSeat, 10) } : {}),
        ...(venueId ? { venue_id: venueId } : {}),
        ...(moveExisting ? { move_existing: true } : {}),
      };
      setWrongTableAlert(null);
      const res = await fetchImpl('/api/commander/dealer/player-scan-in', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify(scanPayload),
      });
      const json = await readJson(res);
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
      const seatNum = d.seat_number || selectedSeat;
      const playerName = d.player_name || 'Player';
      playScanTone('success');
      recordScanTelemetry({
        venueId,
        eventType: d.moved ? 'tablet_qr_transfer' : 'tablet_qr_seat',
        message: d.moved
          ? `Moved ${playerName} From Table ${d.from_table} Seat ${d.from_seat} To Table ${tableNumber} Seat ${seatNum}`
          : `Seated ${playerName} At Table ${tableNumber} Seat ${seatNum}`,
        memberId: d.member_id || null,
        tableNumber,
      });
      setSeatedBanner({
        playerName,
        photoUrl: d.photo_url || null,
        seatNumber: seatNum,
        mode: d.mode || 'cash',
        action: d.action || null,
        currentChips: d.current_chips ?? null,
        timeMinutes: d.time_allocated_minutes ?? d.time_minutes ?? null,
        subtitle: d.moved
          ? `Moved From Table ${d.from_table} Seat ${d.from_seat} To Table ${tableNumber} Seat ${seatNum}`
          : null,
      });
      setManualCode('');
      broadcastChange('tables');
      if (d.mode === 'tournament') broadcastChange('tournaments');
      broadcastChange('members');
      onSeated?.(d);

      // Continuous Rapid-Seat Mode: auto-advance to next open seat & reopen camera after 1.4s
      if (rapidModeRef.current) {
        const remaining = openSeatsRef.current.filter((s) => Number(s) !== Number(seatNum));
        if (remaining.length > 0) {
          rapidTimerRef.current = setTimeout(() => {
            setSelectedSeat(remaining[0]);
            startCamera();
          }, 1400);
        }
      }
    } catch (err) {
      playScanTone('error');
      if (venueId && isNetworkWriteError(err)) {
        const queuedKey = `scanin_offline_${tableNumber}_${normalized}_${selectedSeat || 'auto'}`;
        enqueuePendingAction(venueId, {
          url: '/api/commander/dealer/player-scan-in',
          method: 'POST',
          body: {
            qr_code: normalized,
            table_number: parseInt(tableNumber, 10),
            ...(selectedSeat ? { seat_number: parseInt(selectedSeat, 10) } : {}),
            venue_id: venueId,
            ...(moveExisting ? { move_existing: true } : {}),
          },
          idempotencyKey: queuedKey,
          label: `Seat ${normalized.slice(0, 18)} At Table ${tableNumber}${selectedSeat ? ` Seat ${selectedSeat}` : ''}`,
        });
        refreshQueuedScans();
        setErrorMsg('Wi-Fi Offline - Scan Queued Safely. Tap Retry Queued Scans Once Back Online.');
      } else {
        setErrorMsg('Network Error Seating Player. Please Try Again.');
      }
    } finally {
      setSubmitting(false);
      busyRef.current = false;
    }
  }, [venueId, tableNumber, selectedSeat, stopCamera, getFetchImpl, onSeated, startCamera, refreshQueuedScans]);
  seatByCodeRef.current = seatByCode;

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
      const endpoint = kind === 'unseat'
        ? '/api/commander/dealer/player-unseat'
        : '/api/commander/dealer/session-action';
      const body = kind === 'unseat'
        ? (transferPrompt.sessionId
            ? { session_id: transferPrompt.sessionId }
            : { table_number: parseInt(tableNumber, 10), seat_number: transferPrompt.fromSeat, venue_id: venueId })
        : {
            table_number: parseInt(tableNumber, 10),
            seat_number: transferPrompt.fromSeat,
            venue_id: venueId,
            action: 'add_time',
            minutes: 60,
          };
      const res = await commanderFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        playScanTone('error');
        setErrorMsg(extractErr(json, kind === 'unseat' ? 'Could Not Unseat Player' : 'Could Not Add Time'));
        return;
      }
      playScanTone('success');
      setSeatedBanner({
        playerName: transferPrompt.playerName,
        photoUrl: transferPrompt.photoUrl,
        seatNumber: transferPrompt.fromSeat,
        subtitle: kind === 'unseat'
          ? `Cashed Out & Unseated From Table ${tableNumber} Seat ${transferPrompt.fromSeat}`
          : `Added 60 Minutes At Table ${tableNumber} Seat ${transferPrompt.fromSeat}`,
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
  }, [scanning, scheduleDetect]);

  // Screen Wake Lock + visibilitychange safe camera reclaim for iOS/Android tablets
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    let active = true;
    const acquireWakeLock = async () => {
      try {
        if (navigator?.wakeLock?.request && active) {
          wakeLockRef.current = await navigator.wakeLock.request('screen');
        }
      } catch {
        // unsupported or denied
      }
    };
    acquireWakeLock();

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopCamera();
      } else if (document.visibilityState === 'visible' && open && !busyRef.current && !seatedBanner && !transferPrompt) {
        acquireWakeLock();
        startCamera();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      wakeLockRef.current?.release?.().catch?.(() => {});
      wakeLockRef.current = null;
    };
  }, [open, stopCamera, startCamera, seatedBanner, transferPrompt]);

  // Sync seat selection & auto-start camera on open
  useEffect(() => {
    if (!open) {
      stopCamera();
      setSeatedBanner(null);
      setTransferPrompt(null);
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
    if (!open || submitting || seatedBanner || transferPrompt) return undefined;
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
  }, [open, submitting, seatedBanner, transferPrompt, manualCode]);

  // Capture Bluetooth / USB hardware-wedge scans directly on the table tablet
  useEffect(() => {
    if (!open) return undefined;
    const detach = attachWindowHardwareWedge({
      onScan: (parsed) => {
        if (!isMemberCardScan(parsed) && !isStaffBadgeScan(parsed)) return;
        const code = parsed.code || parsed.raw;
        if (code) seatByCodeRef.current?.(code);
      },
    });
    return () => detach();
  }, [open]);

  if (!open) return null;

  const hasStaffSession = Boolean(getStaffSession());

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
        <div className="flex items-center gap-1.5">
          <SatinChip
            selected={rapidMode}
            onClick={() => setRapidMode((prev) => !prev)}
            className="text-[11px] px-2.5 py-1"
          >
            <Zap className="w-3 h-3 mr-1 inline" /> Rapid-Seat
          </SatinChip>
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
                className="w-full py-2.5 inline-flex items-center justify-center gap-1.5 text-xs font-bold"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                {transferPrompt.sameTable
                  ? `Move To Seat ${selectedSeat} (Keep Clock)`
                  : `Move From Table ${transferPrompt.fromTable} Seat ${transferPrompt.fromSeat} To Seat ${selectedSeat}`}
              </SatinButton>
            )}
            {transferPrompt.sameTable && hasStaffSession && (
              <div className="grid grid-cols-2 gap-2">
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => handleSeatedQuickAction('add_time')}
                  className="inline-flex items-center justify-center gap-1.5 text-xs"
                >
                  <Clock className="w-3.5 h-3.5" /> Add 60m
                </SatinButton>
                <SatinButton
                  variant="danger"
                  size="sm"
                  onClick={() => handleSeatedQuickAction('unseat')}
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

      {seatedBanner && !submitting && (
        <div role="status" className="mb-4 p-4 rounded-xl bg-[#0C55C0]/20 border border-[#1054AE] text-center space-y-3">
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
                ? `${seatedBanner.playerName} Signed In`
                : seatedBanner.mode === 'tournament'
                  ? `${seatedBanner.playerName} Registered & Verified`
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
            {rapidMode && openSeats.filter((s) => Number(s) !== Number(seatedBanner.seatNumber)).length > 0 && (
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

      {!submitting && !seatedBanner && !transferPrompt && (
        <div className="space-y-3">
          {scanning ? (
            <div className="space-y-2.5">
              <div className="relative rounded-xl overflow-hidden bg-black border border-[#445E77]">
                <video ref={videoRef} autoPlay playsInline muted className="w-full aspect-[4/3] object-cover" />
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
              <div className={`grid ${torchSupported ? 'grid-cols-3' : 'grid-cols-2'} gap-2`}>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const next = facingMode === 'user' ? 'environment' : 'user';
                    setFacingMode(next);
                    setPreferredTabletCameraFacing(next);
                    startCamera(next);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 text-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Flip Camera
                </SatinButton>
                {torchSupported && (
                  <SatinButton
                    variant={torchOn ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={handleToggleTorch}
                    className="inline-flex items-center justify-center gap-1.5 text-xs"
                  >
                    <Flashlight className="w-3.5 h-3.5" aria-hidden="true" /> {torchOn ? 'Light On' : 'Light'}
                  </SatinButton>
                )}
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
                placeholder="CMD-1996-ABC12345 Or STAFF Badge"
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
