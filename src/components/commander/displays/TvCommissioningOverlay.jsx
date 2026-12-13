/**
 * TvCommissioningOverlay
 *
 * Lightweight TV-side companion mounted dynamically (ssr: false) inside
 * TvDisplayShell. Handles two zero-polling fleet operations:
 *  1. 1920x1080 edge-to-edge bezel & overscan calibration ruler grid
 *     (`data-tv-commissioning-grid="1"`) driven by either
 *     `deviceConfig.config.commissioning_until` or Realtime `commissioning_grid`.
 *  2. On-demand Live Proof responder triggered by Realtime `capture_proof` or
 *     a fresh `deviceConfig.config.proof_requested_at` timestamp, posting a
 *     bounded (<1.4 KB) PII-free DOM snapshot to POST /api/commander/displays/proof.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTvRealtime, matchesIdentifyTarget } from '../../../lib/commander/tvRealtime';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { DEVICE_CREDENTIAL_HEADER, tvCredentialHeaders } from '../../../lib/commander/deviceCredentialClient';
import { getSyncedServerNowMs } from '../../../lib/commander/tvClockSync';
import { collectClientLiveProof } from '../../../lib/commander/tvLiveProof';

const DEFAULT_GRID_MS = 90000;

export default function TvCommissioningOverlay({
  venueId = null,
  deviceId = '',
  deviceConfig = null,
  screenName = '',
  isPreview = false,
}) {
  const [gridUntilMs, setGridUntilMs] = useState(0);
  const [nowTick, setNowTick] = useState(0);
  const lastProofReqRef = useRef('');
  const proofBusyRef = useRef(false);

  const resolvedDeviceId = String(deviceId || deviceConfig?.device_id || '').trim();
  const cfgUntil = Number(deviceConfig?.config?.commissioning_until) || 0;

  useEffect(() => {
    if (cfgUntil > getSyncedServerNowMs()) {
      setGridUntilMs(cfgUntil);
    } else if (cfgUntil === 0 && deviceConfig?.config && !('commissioning_until' in deviceConfig.config)) {
      setGridUntilMs(0);
    }
  }, [cfgUntil, deviceConfig]);

  const showGrid = gridUntilMs > getSyncedServerNowMs();

  useEffect(() => {
    if (!showGrid) return undefined;
    const msLeft = Math.max(250, gridUntilMs - getSyncedServerNowMs());
    const t = setTimeout(() => {
      setGridUntilMs(0);
      setNowTick((n) => n + 1);
    }, Math.min(msLeft, DEFAULT_GRID_MS));
    return () => clearTimeout(t);
  }, [showGrid, gridUntilMs, nowTick]);

  const submitProofSnapshot = useCallback(async () => {
    if (isPreview || !resolvedDeviceId || !venueId || proofBusyRef.current) return;
    const credHeaders = tvCredentialHeaders(resolvedDeviceId, venueId);
    const hasDeviceCred = Boolean(credHeaders[DEVICE_CREDENTIAL_HEADER]);
    const hasStaff = Boolean(getStaffSession());
    if (!hasDeviceCred && !hasStaff) return;
    proofBusyRef.current = true;
    try {
      const proof = collectClientLiveProof({
        screen: screenName || deviceConfig?.display_mode || '',
        sha: deviceConfig?.config?.telemetry?.build_sha || '',
      });
      if (!proof) return;
      const sendReq = hasDeviceCred ? fetch : commanderFetch;
      await sendReq('/api/commander/displays/proof', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...credHeaders },
        body: JSON.stringify({
          action: 'submit',
          venue_id: venueId,
          device_id: resolvedDeviceId,
          proof,
        }),
      }).catch(() => {});
    } finally {
      proofBusyRef.current = false;
    }
  }, [isPreview, resolvedDeviceId, venueId, screenName, deviceConfig]);

  const submitProofRef = useRef(submitProofSnapshot);
  submitProofRef.current = submitProofSnapshot;

  // Trigger Live Proof upload when config.proof_requested_at advances
  const cfgProofReqAt = typeof deviceConfig?.config?.proof_requested_at === 'string'
    ? deviceConfig.config.proof_requested_at
    : '';
  useEffect(() => {
    if (!cfgProofReqAt || !resolvedDeviceId || !venueId) return undefined;
    if (lastProofReqRef.current === '') {
      // On first mount, only respond if requested within the last 20 seconds (clock-skew immune)
      const ageMs = getSyncedServerNowMs() - Date.parse(cfgProofReqAt);
      lastProofReqRef.current = cfgProofReqAt;
      if (Number.isFinite(ageMs) && ageMs >= -5000 && ageMs <= 20000) {
        submitProofRef.current?.();
      }
      return undefined;
    }
    if (cfgProofReqAt !== lastProofReqRef.current) {
      lastProofReqRef.current = cfgProofReqAt;
      submitProofRef.current?.();
    }
    return undefined;
  }, [cfgProofReqAt, resolvedDeviceId, venueId]);

  useTvRealtime(
    venueId,
    (batch) => {
      const events = Array.isArray(batch?.events) ? batch.events : (batch?.event ? [batch.event] : []);
      const payload = batch?.payload || {};
      if (!matchesIdentifyTarget(payload, resolvedDeviceId)) return;
      if (events.includes('commissioning_grid')) {
        if (payload.show === false) {
          setGridUntilMs(0);
        } else {
          const duration = Math.min(DEFAULT_GRID_MS, Math.max(5000, Number(payload.duration_ms) || DEFAULT_GRID_MS));
          setGridUntilMs(getSyncedServerNowMs() + duration);
        }
      }
      if (events.includes('capture_proof')) {
        submitProofRef.current?.();
      }
    },
    {
      events: ['commissioning_grid', 'capture_proof'],
      debounceMs: 50,
      enabled: Boolean(venueId),
    }
  );

  // Also allow same-window custom event for deterministic testing / local commissioning
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onGrid = (evt) => {
      const detail = evt?.detail || {};
      if (!matchesIdentifyTarget(detail, resolvedDeviceId)) return;
      if (detail.show === false) setGridUntilMs(0);
      else {
        const duration = Math.min(DEFAULT_GRID_MS, Math.max(250, Number(detail.duration_ms) || DEFAULT_GRID_MS));
        setGridUntilMs(getSyncedServerNowMs() + duration);
      }
    };
    window.addEventListener('commander-tv-commissioning-grid', onGrid);
    return () => window.removeEventListener('commander-tv-commissioning-grid', onGrid);
  }, [resolvedDeviceId]);

  if (!showGrid) return null;

  const viewportLabel = typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : '1920x1080';
  const overscanPct = Number(deviceConfig?.config?.overscan_pct) || 0;

  return (
    <div
      role="status"
      aria-live="polite"
      data-tv-commissioning-grid="1"
      className="no-print"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 125,
        background: 'rgba(4, 13, 24, 0.92)',
        color: '#FFFFFF',
        pointerEvents: 'none',
        boxSizing: 'border-box',
        border: '6px solid #F2F7FF',
      }}
    >
      {/* 2.5% and 5% Safe-Area Overscan Guides */}
      <div
        style={{
          position: 'absolute',
          inset: '2.5%',
          border: '2px dashed #1054AE',
          boxSizing: 'border-box',
        }}
      />
      <div
        style={{
          position: 'absolute',
          inset: '5%',
          border: '2px solid #445E77',
          boxSizing: 'border-box',
        }}
      />

      {/* Corner Calibration Targets */}
      {[
        { top: 10, left: 10, label: 'TL 0%' },
        { top: 10, right: 10, label: 'TR 0%' },
        { bottom: 10, left: 10, label: 'BL 0%' },
        { bottom: 10, right: 10, label: 'BR 0%' },
      ].map((c) => (
        <div
          key={c.label}
          style={{
            position: 'absolute',
            ...c,
            padding: '6px 12px',
            borderRadius: 8,
            background: '#1054AE',
            color: '#FFFFFF',
            fontSize: 18,
            fontWeight: 900,
            fontFamily: 'monospace',
          }}
        >
          {c.label}
        </div>
      ))}

      {/* Center Readout Card */}
      <div
        style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          maxWidth: 780,
          width: '80%',
          background: '#0A1829',
          border: '4px solid #1054AE',
          borderRadius: 24,
          padding: '32px 40px',
          textAlign: 'center',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.85)',
        }}
      >
        <p style={{ margin: '0 0 10px', fontSize: 18, fontWeight: 800, letterSpacing: 3, textTransform: 'uppercase', color: '#BDD0E2' }}>
          Wall Commissioning Calibration Grid
        </p>
        <p style={{ margin: '0 0 14px', fontSize: 42, fontWeight: 900, color: '#FFFFFF', lineHeight: 1.1 }}>
          1920x1080 Bezel Alignment
        </p>
        <p style={{ margin: '0 0 12px', fontSize: 22, fontWeight: 700, color: '#DCE8F5' }}>
          Verify All Four White Corner Borders Are Visible. Adjust Overscan Inset From Commander Displays If Clipped.
        </p>
        <p style={{ margin: 0, fontSize: 20, fontWeight: 800, fontFamily: 'monospace', color: '#F2F7FF' }}>
          {deviceConfig?.device_name || resolvedDeviceId || 'Room TV'} · {viewportLabel} · Overscan {overscanPct}%
        </p>
      </div>
    </div>
  );
}
