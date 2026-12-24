/**
 * Streamlined Table Tablet Assignment & In-App QR Pairing Modal
 * Lazy-loaded via next/dynamic({ ssr: false }) from pages/commander/table-tablets.js.
 *
 * Gives floor staff and dealers two dead-simple ways to set up the physical
 * tablet in their hand without leaving the Club Commander web app:
 *   1. One-Tap Open Position Claim: tap "This Device Is Table 1" on any open
 *      table position (tables already paired to another tablet are marked
 *      "Taken" and disabled).
 *   2. In-App Pairing QR Scanner: scan a table's Pairing QR code from the
 *      Wall Sheet or Manager's screen using the tablet camera, hardware wedge,
 *      or pasted pairing code.
 *
 * Once claimed or redeemed, requests native browser Fullscreen (hiding any
 * browser URL bar) and immediately PIN-locks the tablet to that table.
 */
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Camera,
  CheckCircle2,
  Loader2,
  Lock,
  Maximize2,
  QrCode,
  RefreshCw,
  ScanLine,
  Tablet,
  Wifi,
  X,
  AlertTriangle,
} from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { asArray } from '../../../lib/commander/apiShape';
import { getDeviceCredential } from '../../../lib/commander/tabletCredentialClient';
import {
  extractLocalCredentialPairingId,
  parseScannedTabletPairingInput,
  requestTabletFullscreen,
  resolveTableAssignmentState,
} from '../../../lib/commander/tabletQuickPair';
import { HARDWARE_SCAN_EVENT } from '../../../lib/commander/hardwareWedge';
import { acquireTabletCameraStream, formatCameraError } from '../../../lib/commander/cameraErrors';
import {
  OFFLINE_TAKEOVER_MS,
  runTabletPreMountCheck,
  toggleCameraTorch,
  triggerTabletScanFeedback,
} from '../../../lib/commander/tabletKioskGuards';

export default function TabletQuickPairModal({
  open = false,
  initialMode = 'pick', // 'pick' | 'qr'
  tables = [],
  venueId = null,
  venueName = '',
  displayStatus = null,
  registryError = false,
  claimingTable = null,
  onClaimTable,
  onTakeoverOfflineTable,
  onReplaceActiveTable,
  onRedeemQrPairing,
  onRefreshStatus,
  onClose,
}) {
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraFacing, setCameraFacing] = useState('environment');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [redeemingQr, setRedeemingQr] = useState(false);
  const [takingOverTable, setTakingOverTable] = useState(null);
  const [confirmReplaceTable, setConfirmReplaceTable] = useState(null);
  const [preMountCheck, setPreMountCheck] = useState(null);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanIntervalRef = useRef(null);
  const scanTimeoutRef = useRef(null);
  const scannerGenRef = useRef(0);
  const qrSubmitRef = useRef(false);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onRedeemRef = useRef(onRedeemQrPairing);
  onRedeemRef.current = onRedeemQrPairing;
  const onClaimRef = useRef(onClaimTable);
  onClaimRef.current = onClaimTable;

  const stopCamera = useCallback(() => {
    scannerGenRef.current += 1;
    if (scanTimeoutRef.current) {
      clearTimeout(scanTimeoutRef.current);
      scanTimeoutRef.current = null;
    }
    if (scanIntervalRef.current) {
      clearInterval(scanIntervalRef.current);
      scanIntervalRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setTorchSupported(false);
    setTorchOn(false);
    setCameraOpen(false);
  }, []);

  const handleDecodedPairingValue = useCallback(async (rawVal) => {
    const parsed = parseScannedTabletPairingInput(rawVal, venueId);
    if (!parsed.ok) {
      qrSubmitRef.current = false;
      triggerTabletScanFeedback('error');
      setErrorMsg(parsed.error || 'Invalid Pairing QR Code');
      return false;
    }

    const localToken = venueId ? getDeviceCredential(venueId, parsed.tableNumber) : '';
    const localPid = extractLocalCredentialPairingId(localToken);
    const assignState = resolveTableAssignmentState(parsed.tableNumber, displayStatus, localPid);
    if (assignState.takenByOther) {
      qrSubmitRef.current = false;
      triggerTabletScanFeedback('error');
      setErrorMsg(`Table ${parsed.tableNumber} Is Already Assigned To Another Tablet - Choose An Open Table Below`);
      return false;
    }

    setErrorMsg('');
    setRedeemingQr(true);
    stopCamera();
    try {
      if (parsed.kind === 'pairing_code' && parsed.pairingCode) {
        const ok = await onRedeemRef.current?.({
          tableNumber: parsed.tableNumber,
          pairingCode: parsed.pairingCode,
          scannedVenueId: parsed.venueId,
        });
        if (!ok) {
          triggerTabletScanFeedback('error');
          onRefreshStatus?.();
          setErrorMsg(`Could Not Pair Table ${parsed.tableNumber} - Check If Position Was Just Taken`);
          return false;
        }
        triggerTabletScanFeedback('success');
        return true;
      }
      if (parsed.kind === 'table_url') {
        const ok = await onClaimRef.current?.(parsed.tableNumber);
        if (!ok) {
          triggerTabletScanFeedback('error');
          onRefreshStatus?.();
          setErrorMsg(`Could Not Claim Table ${parsed.tableNumber} - Check If Position Was Just Taken`);
          return false;
        }
        triggerTabletScanFeedback('success');
        return true;
      }
      return false;
    } finally {
      qrSubmitRef.current = false;
      setRedeemingQr(false);
    }
  }, [venueId, displayStatus, stopCamera, onRefreshStatus]);

  const startCamera = useCallback((facing = cameraFacing) => {
    stopCamera();
    setErrorMsg('');
    qrSubmitRef.current = false;
    setCameraOpen(true);
    const gen = scannerGenRef.current;

    scanTimeoutRef.current = setTimeout(async () => {
      scanTimeoutRef.current = null;
      if (scannerGenRef.current !== gen) return;
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraOpen(false);
        setErrorMsg('Camera Unavailable On This Browser - Tap An Open Table Below Or Paste Pairing Code');
        return;
      }
      try {
        const stream = await acquireTabletCameraStream(facing);
        if (scannerGenRef.current !== gen) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        try {
          const track = stream.getVideoTracks?.()?.[0];
          const caps = typeof track?.getCapabilities === 'function' ? track.getCapabilities() : null;
          setTorchSupported(Boolean(caps?.torch));
        } catch {
          setTorchSupported(false);
        }
        let attempts = 0;
        const attachVideo = () => {
          if (scannerGenRef.current !== gen) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            videoRef.current.play().catch(() => {});
          } else if (attempts < 20) {
            attempts += 1;
            scanTimeoutRef.current = setTimeout(attachVideo, 100);
            return;
          } else {
            // Video element failed to mount after retries — release camera tracks cleanly.
            stream.getTracks().forEach((t) => t.stop());
            if (streamRef.current === stream) streamRef.current = null;
            setCameraOpen(false);
            setErrorMsg('Camera Preview Unavailable - Tap An Open Table Below Or Paste Pairing Code');
            return;
          }
          Promise.all([
            import('../../../lib/commander/registerQrFallback'),
            import('../../../lib/commander/qrDecode'),
          ]).then(([{ ensureQrFallbackInstalled }, { decodeQrFromSource }]) => {
            if (scannerGenRef.current !== gen) return;
            ensureQrFallbackInstalled();
            scanIntervalRef.current = setInterval(async () => {
              if (scannerGenRef.current !== gen || qrSubmitRef.current) return;
              if (!videoRef.current || videoRef.current.readyState < 2) return;
              try {
                const decoded = await decodeQrFromSource(videoRef.current);
                if (scannerGenRef.current !== gen || qrSubmitRef.current) return;
                if (decoded?.ok && decoded.value) {
                  qrSubmitRef.current = true;
                  requestTabletFullscreen().catch(() => {});
                  await handleDecodedPairingValue(decoded.value);
                }
              } catch {
                // Ignore transient frame decode errors
              }
            }, 260);
          }).catch(() => {
            if (scannerGenRef.current === gen) {
              setErrorMsg('QR Auto-Detect Unavailable - Tap An Open Table Below Or Paste Pairing Code');
            }
          });
        };
        attachVideo();
      } catch (camErr) {
        if (scannerGenRef.current !== gen) return;
        setCameraOpen(false);
        setErrorMsg(formatCameraError(camErr) || 'Camera Access Denied - Tap An Open Table Below Or Paste Pairing Code');
      }
    }, 180);
  }, [cameraFacing, stopCamera, handleDecodedPairingValue]);

  const startCameraRef = useRef(startCamera);
  startCameraRef.current = startCamera;

  useEffect(() => {
    if (!open) {
      stopCamera();
      setErrorMsg('');
      setManualInput('');
      setRedeemingQr(false);
      setTakingOverTable(null);
      setConfirmReplaceTable(null);
      qrSubmitRef.current = false;
      return undefined;
    }
    let active = true;
    setErrorMsg('');
    setManualInput('');
    runTabletPreMountCheck().then((res) => {
      if (active) setPreMountCheck(res);
    }).catch(() => {});
    if (initialMode === 'qr') {
      startCameraRef.current('environment');
    }
    return () => {
      active = false;
      stopCamera();
    };
  }, [open, initialMode, stopCamera]);

  // Listen for USB / Bluetooth hardware QR scanner while modal is open
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const onHardwareScan = (event) => {
      const detail = event?.detail;
      const code = String(detail?.raw || detail?.code || '').trim();
      if (!code || qrSubmitRef.current || claimingTable !== null || redeemingQr) return;
      event.preventDefault();
      qrSubmitRef.current = true;
      requestTabletFullscreen().catch(() => {});
      handleDecodedPairingValue(code);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [open, claimingTable, redeemingQr, handleDecodedPairingValue]);

  const sortedTables = useMemo(() => {
    return [...asArray(tables)]
      .filter((t) => t && Number.isInteger(Number(t.table_number ?? t.number)) && Number(t.table_number ?? t.number) > 0)
      .sort((a, b) => Number(a.table_number ?? a.number) - Number(b.table_number ?? b.number));
  }, [tables]);

  const tableRows = useMemo(() => {
    return sortedTables.map((table) => {
      const tNum = Number(table.table_number ?? table.number);
      const localToken = venueId ? getDeviceCredential(venueId, tNum) : '';
      const localPid = extractLocalCredentialPairingId(localToken);
      const state = resolveTableAssignmentState(tNum, displayStatus, localPid);
      const games = Array.isArray(table.commander_games) ? table.commander_games : [];
      const liveGame = games.find((g) => g && g.status !== 'closed') || null;
      const isTourn = Boolean(table.mode === 'tournament' || table.table_purpose === 'tournament' || table.tournament_id);
      const subtitle = isTourn
        ? (table._tournamentData?.name || table.tournament?.name || 'Tournament Table')
        : liveGame?.stakes
          ? `${liveGame.stakes} ${(liveGame.game_type || table.game_type || 'Cash').toUpperCase()}`
          : (table.table_name && table.table_name !== `Table ${tNum}` ? table.table_name : `${table.max_seats || 9}-Seat Table`);
      const rawEntry = displayStatus && typeof displayStatus === 'object'
        ? (displayStatus[tNum] || displayStatus[String(tNum)] || null)
        : null;
      const entry = Array.isArray(rawEntry) ? (rawEntry[0] || null) : rawEntry;
      const hbMs = entry?.last_heartbeat ? new Date(entry.last_heartbeat).getTime() : NaN;
      const hbAgeMs = Number.isFinite(hbMs) ? Math.max(0, Date.now() - hbMs) : Infinity;
      const canTakeoverOffline = Boolean(state.takenByOther && (!state.isOnline || hbAgeMs > OFFLINE_TAKEOVER_MS));
      return {
        table,
        tNum,
        subtitle,
        canTakeoverOffline,
        ...state,
      };
    });
  }, [sortedTables, venueId, displayStatus]);

  const openCount = useMemo(() => tableRows.filter((r) => r.isOpen).length, [tableRows]);
  const takenCount = tableRows.length - openCount;
  const checkingRegistry = displayStatus === null && !registryError;
  const busy = claimingTable !== null || redeemingQr || takingOverTable !== null;

  const toggleCameraFacing = () => {
    const next = cameraFacing === 'environment' ? 'user' : 'environment';
    setCameraFacing(next);
    if (cameraOpen) startCamera(next);
  };

  const handleTapClaimTable = async (tNum) => {
    if (busy || checkingRegistry) return;
    setErrorMsg('');
    // Trigger native browser fullscreen synchronously inside the user tap gesture
    requestTabletFullscreen().catch(() => {});
    const ok = await onClaimTable?.(tNum);
    triggerTabletScanFeedback(ok ? 'success' : 'error');
    if (!ok) {
      onRefreshStatus?.();
    }
  };

  const handleTakeoverOffline = async (tNum) => {
    if (busy || checkingRegistry || !onTakeoverOfflineTable) return;
    setErrorMsg('');
    setTakingOverTable(tNum);
    requestTabletFullscreen().catch(() => {});
    try {
      const ok = await onTakeoverOfflineTable(tNum);
      triggerTabletScanFeedback(ok ? 'success' : 'error');
      if (!ok) {
        onRefreshStatus?.();
      }
    } finally {
      setTakingOverTable(null);
    }
  };

  const handleReplaceActive = async (tNum) => {
    if (busy || checkingRegistry || !onReplaceActiveTable) return;
    if (confirmReplaceTable !== tNum) {
      setConfirmReplaceTable(tNum);
      return;
    }
    setConfirmReplaceTable(null);
    setErrorMsg('');
    setTakingOverTable(tNum);
    requestTabletFullscreen().catch(() => {});
    try {
      const ok = await onReplaceActiveTable(tNum);
      triggerTabletScanFeedback(ok ? 'success' : 'error');
      if (!ok) {
        onRefreshStatus?.();
      }
    } finally {
      setTakingOverTable(null);
    }
  };

  const handleToggleTorch = async () => {
    if (!streamRef.current) return;
    const next = !torchOn;
    const res = await toggleCameraTorch(streamRef.current, next);
    if (res.supported) setTorchOn(res.enabled);
  };

  const handleManualSubmit = async () => {
    if (!manualInput.trim() || busy) return;
    qrSubmitRef.current = true;
    requestTabletFullscreen().catch(() => {});
    await handleDecodedPairingValue(manualInput.trim());
  };

  return (
    <SatinDialog
      id="tablet-quick-pair-modal"
      open={open}
      onDismiss={() => { if (!busy) onCloseRef.current?.(); }}
      label="Assign This Tablet To A Table"
      style={{ maxWidth: 880, width: '100%', maxHeight: '92dvh', overflowY: 'auto', padding: 20 }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{
            width: 42, height: 42, borderRadius: 12, flexShrink: 0,
            background: 'rgba(16, 84, 174, 0.22)', border: '1px solid rgba(16, 84, 174, 0.6)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <Tablet size={20} color="#F2F7FF" aria-hidden="true" />
          </div>
          <div>
            <h3 style={{ margin: 0, fontSize: 19, fontWeight: 800, color: '#F2F7FF' }}>
              Assign This Tablet To A Table
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: '#BDD0E2', lineHeight: 1.4 }}>
              Tap An Open Table Below Or Scan Its Pairing QR Code. This Device Enters Full Screen And Locks With Manager PIN Automatically.
            </p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          size="md"
          disabled={busy}
          onClick={() => onCloseRef.current?.()}
          aria-label="Close Assign This Tablet"
          style={{ minHeight: 44, minWidth: 44, padding: '8px 10px' }}
        >
          <X size={18} aria-hidden="true" />
        </SatinButton>
      </div>

      {/* Pre-Mount Device Readiness Strip */}
      {preMountCheck && (
        <div
          data-testid="pre-mount-device-check"
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            marginBottom: 14,
            padding: '8px 12px',
            borderRadius: 10,
            background: 'rgba(10, 24, 41, 0.85)',
            border: '1px solid #2A4560',
            fontSize: 11,
            fontWeight: 700,
          }}
        >
          <span style={{ color: '#9FB3C8', marginRight: 2 }}>Device Check:</span>
          <span style={{
            padding: '2px 8px', borderRadius: 999,
            background: preMountCheck.kioskReady ? 'rgba(16, 84, 174, 0.22)' : 'rgba(148, 163, 184, 0.16)',
            border: `1px solid ${preMountCheck.kioskReady ? 'rgba(16, 84, 174, 0.6)' : 'rgba(148, 163, 184, 0.4)'}`,
            color: preMountCheck.kioskReady ? '#F2F7FF' : '#BDD0E2',
          }}>
            {preMountCheck.standalone ? 'Home Screen App' : preMountCheck.fullscreen ? 'Full Screen Ready' : 'Browser Tab Mode'}
          </span>
          <span style={{
            padding: '2px 8px', borderRadius: 999,
            background: preMountCheck.camera === 'denied' || preMountCheck.camera === 'unsupported'
              ? 'rgba(239, 68, 68, 0.16)' : 'rgba(16, 84, 174, 0.22)',
            border: `1px solid ${preMountCheck.camera === 'denied' || preMountCheck.camera === 'unsupported'
              ? 'rgba(239, 68, 68, 0.5)' : 'rgba(16, 84, 174, 0.6)'}`,
            color: preMountCheck.camera === 'denied' || preMountCheck.camera === 'unsupported' ? '#FCA5A5' : '#F2F7FF',
          }}>
            {preMountCheck.camera === 'denied'
              ? 'Camera Denied'
              : preMountCheck.camera === 'unsupported'
                ? 'No Camera'
                : 'Camera Ready'}
          </span>
          <span style={{
            padding: '2px 8px', borderRadius: 999,
            background: preMountCheck.online ? 'rgba(16, 84, 174, 0.22)' : 'rgba(239, 68, 68, 0.16)',
            border: `1px solid ${preMountCheck.online ? 'rgba(16, 84, 174, 0.6)' : 'rgba(239, 68, 68, 0.5)'}`,
            color: preMountCheck.online ? '#F2F7FF' : '#FCA5A5',
          }}>
            {preMountCheck.online ? 'Network Online' : 'Network Offline'}
          </span>
          <span style={{
            padding: '2px 8px', borderRadius: 999,
            background: preMountCheck.wakeLock ? 'rgba(16, 84, 174, 0.22)' : 'rgba(148, 163, 184, 0.14)',
            border: `1px solid ${preMountCheck.wakeLock ? 'rgba(16, 84, 174, 0.55)' : 'rgba(148, 163, 184, 0.35)'}`,
            color: preMountCheck.wakeLock ? '#F2F7FF' : '#BDD0E2',
          }}>
            {preMountCheck.wakeLock ? 'Wake Lock Supported' : 'Standard Screen Timer'}
          </span>
          <SatinButton
            variant="ghost"
            size="sm"
            data-testid="pre-mount-test-chime-btn"
            onClick={() => triggerTabletScanFeedback('success')}
            className="min-h-[44px] sm:min-h-[34px]"
            style={{ marginLeft: 'auto', padding: '2px 10px', fontSize: 11 }}
          >
            Test Chime
          </SatinButton>
        </div>
      )}

      {/* Error Banner */}
      {errorMsg && (
        <div
          role="alert"
          data-testid="quick-pair-error"
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            borderRadius: 10,
            background: 'rgba(239, 68, 68, 0.16)',
            border: '1px solid rgba(239, 68, 68, 0.6)',
            color: '#FCA5A5',
            fontSize: 13,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Option 1: In-App QR Pairing Scanner */}
      <SatinPanel depth="inset" style={{ padding: 14, marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <QrCode size={17} color="#F2F7FF" aria-hidden="true" />
            <div>
              <div style={{ fontSize: 14, fontWeight: 800, color: '#F2F7FF' }}>
                Scan Pairing QR Code
              </div>
              <div style={{ fontSize: 11, color: '#BDD0E2' }}>
                Point This Tablet At Any Table Tile On The Pairing QR Wall Sheet Or Manager Screen.
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {cameraOpen ? (
              <>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={toggleCameraFacing}
                  data-testid="quick-pair-flip-camera-btn"
                  style={{ minHeight: 44 }}
                >
                  <Camera size={14} aria-hidden="true" />
                  {cameraFacing === 'environment' ? 'Switch To Front Camera' : 'Switch To Rear Camera'}
                </SatinButton>
                {torchSupported && (
                  <SatinButton
                    variant={torchOn ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={handleToggleTorch}
                    data-testid="quick-pair-torch-btn"
                    style={{ minHeight: 44 }}
                  >
                    {torchOn ? 'Light On' : 'Light Off'}
                  </SatinButton>
                )}
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={stopCamera}
                  style={{ minHeight: 44 }}
                >
                  Close Camera
                </SatinButton>
              </>
            ) : (
              <SatinButton
                variant="primary"
                size="md"
                disabled={busy}
                onClick={() => startCamera(cameraFacing)}
                data-testid="quick-pair-open-camera-btn"
                style={{ minHeight: 44 }}
              >
                <ScanLine size={15} aria-hidden="true" />
                {redeemingQr ? 'Pairing From QR...' : 'Scan Pairing QR With Camera'}
              </SatinButton>
            )}
          </div>
        </div>

        {cameraOpen && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <div style={{
              width: '100%', maxWidth: 420, aspectRatio: '4 / 3',
              borderRadius: 14, overflow: 'hidden', border: '2px solid #1054AE',
              background: '#040D18', position: 'relative',
            }}>
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            </div>
            <div style={{ display: 'flex', gap: 8, width: '100%', maxWidth: 420 }}>
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleManualSubmit(); }}
                placeholder="Or Paste Pairing Code / Link..."
                aria-label="Pairing Code Or Link"
                style={{
                  flex: 1, minWidth: 0, minHeight: 44, padding: '8px 12px', borderRadius: 10,
                  background: '#040D18', border: '1px solid #445E77', color: '#F2F7FF', fontSize: 13,
                }}
              />
              <SatinButton
                variant="primary"
                size="md"
                disabled={busy || !manualInput.trim()}
                onClick={handleManualSubmit}
                data-testid="quick-pair-manual-submit-btn"
                style={{ minHeight: 44 }}
              >
                Pair
              </SatinButton>
            </div>
          </div>
        )}
      </SatinPanel>

      {/* Option 2: 1-Tap Open Position Grid ("This Device Is Table 1") */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 14, fontWeight: 800, color: '#F2F7FF' }}>
              {venueName ? `${venueName} · ` : ''}Tap An Open Table Position
            </span>
            <span style={{
              padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 800,
              background: 'rgba(16, 84, 174, 0.2)', border: '1px solid rgba(16, 84, 174, 0.55)', color: '#F2F7FF',
            }}>
              {openCount} Open
            </span>
            {takenCount > 0 && (
              <span style={{
                padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700,
                background: 'rgba(148, 163, 184, 0.14)', border: '1px solid rgba(148, 163, 184, 0.35)', color: '#BDD0E2',
              }}>
                {takenCount} Taken
              </span>
            )}
          </div>
          <SatinButton
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onRefreshStatus?.()}
            style={{ minHeight: 44 }}
          >
            <RefreshCw size={13} aria-hidden="true" /> Refresh Positions
          </SatinButton>
        </div>

        {checkingRegistry ? (
          <div style={{ padding: '28px 16px', textAlign: 'center', color: '#BDD0E2', fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            <Loader2 size={18} color="#1054AE" style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true" />
            <span>Checking Open Table Positions...</span>
          </div>
        ) : tableRows.length === 0 ? (
          <div style={{ padding: '28px 16px', borderRadius: 12, border: '1px dashed #445E77', textAlign: 'center', color: '#BDD0E2', fontSize: 13 }}>
            No Tables Configured In This Venue Yet.
          </div>
        ) : (
          <div
            data-testid="quick-claim-table-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
              gap: 10,
            }}
          >
            {tableRows.map((row) => {
              const isClaimingThis = claimingTable === row.tNum;
              const isTakingOverThis = takingOverTable === row.tNum;
              const disabled = row.takenByOther || busy;
              return (
                <div key={row.tNum} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <SatinButton
                    variant={row.takenByOther ? 'secondary' : 'primary'}
                    size="lg"
                    disabled={disabled}
                    data-testid={`quick-claim-table-btn-${row.tNum}`}
                    onClick={() => handleTapClaimTable(row.tNum)}
                    style={{
                      minHeight: 78,
                      width: '100%',
                      padding: '12px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      justifyContent: 'space-between',
                      gap: 6,
                      textAlign: 'left',
                      opacity: row.takenByOther ? 0.52 : 1,
                    }}
                  >
                    <div style={{ display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 800, color: '#F2F7FF' }}>
                        {isClaimingThis
                          ? `Assigning Table ${row.tNum}...`
                          : row.takenByOther
                            ? `Table ${row.tNum} · Taken`
                            : `This Device Is Table ${row.tNum}`}
                      </span>
                      {isClaimingThis ? (
                        <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} aria-hidden="true" />
                      ) : row.takenByOther ? (
                        <Lock size={14} color="#9FB3C8" aria-hidden="true" />
                      ) : row.ownedByThisDevice ? (
                        <CheckCircle2 size={15} color="#F2F7FF" aria-hidden="true" />
                      ) : (
                        <Maximize2 size={14} color="#F2F7FF" aria-hidden="true" />
                      )}
                    </div>

                    <div style={{ display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: '#BDD0E2', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {row.subtitle}
                      </span>
                      <span style={{
                        display: 'inline-flex', alignItems: 'center', gap: 4,
                        fontSize: 10, fontWeight: 800, padding: '2px 7px', borderRadius: 999,
                        background: row.takenByOther ? 'rgba(15, 23, 42, 0.55)' : 'rgba(6, 19, 33, 0.55)',
                        border: `1px solid ${row.takenByOther ? 'rgba(148, 163, 184, 0.4)' : 'rgba(242, 247, 255, 0.35)'}`,
                        color: row.takenByOther ? '#BDD0E2' : '#F2F7FF',
                      }}>
                        {row.takenByOther ? (
                          <>
                            {row.isOnline && <Wifi size={10} aria-hidden="true" />}
                            {row.holderLabel ? `Taken · ${row.holderLabel}` : 'Already Taken'}
                          </>
                        ) : row.ownedByThisDevice ? (
                          'This Tablet · Lock'
                        ) : (
                          'Open · Lock Full Screen'
                        )}
                      </span>
                    </div>
                  </SatinButton>
                  {row.canTakeoverOffline && onTakeoverOfflineTable && (
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      data-testid={`quick-takeover-offline-btn-${row.tNum}`}
                      onClick={() => handleTakeoverOffline(row.tNum)}
                      style={{ minHeight: 44, width: '100%', fontSize: 12, fontWeight: 800 }}
                    >
                      {isTakingOverThis ? `Taking Over Table ${row.tNum}...` : `Take Over Offline Table ${row.tNum}`}
                    </SatinButton>
                  )}
                  {row.takenByOther && !row.canTakeoverOffline && onReplaceActiveTable && (
                    <SatinButton
                      variant={confirmReplaceTable === row.tNum ? 'danger' : 'ghost'}
                      size="sm"
                      disabled={busy}
                      data-testid={`quick-replace-active-btn-${row.tNum}`}
                      onClick={() => handleReplaceActive(row.tNum)}
                      style={{ minHeight: 44, width: '100%', fontSize: 12, fontWeight: 800 }}
                    >
                      {isTakingOverThis
                        ? `Replacing Table ${row.tNum}...`
                        : confirmReplaceTable === row.tNum
                          ? `Confirm Replace Table ${row.tNum}`
                          : `Replace Active Table ${row.tNum}`}
                    </SatinButton>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </SatinDialog>
  );
}
