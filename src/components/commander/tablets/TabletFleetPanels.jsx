/**
 * Tablet Fleet Panels & Secondary Sub-Modals (Wave 2, 2026-12-12)
 *
 * Lazy-loaded via next/dynamic({ ssr: false }) from pages/commander/table-tablets.js
 * to keep Table Tablets hydration fast and lightweight.
 *
 * Includes:
 *   - TabletFleetAssignmentBody: heartbeat & low-battery (<= 15%) fleet rows,
 *     per-tablet Revoke Tablet, Ping Tablet, Reassign Table, Copy URL, QR Pair,
 *     Preview In New Tab link, and manager-only Unpair All Devices.
 *   - QrPairingWizardModal: table selector, pure SVG QR code (via qrcode),
 *     kiosk & preview URL helpers, and instant staff token minting.
 *   - RevokeConfirmationModal: per-device, per-table, or room-wide revoke dialog.
 *   - ReassignTabletModal: revoke old pairing & mint replacement for destination table.
 *   - FullscreenTableChrome: dealer quick-action tray, tournament clock overlay,
 *     call clock overlay, shot clock overlay, and move-mode banner.
 */
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { CallClock, CashAlerts, StackButton } from './DealerTools';
import { tabletTheme } from '../../../lib/commander/tabletTheme';
import useTabletCountdown from '../../../hooks/useTabletCountdown';
import TabletClockDial, { useTabletClockFeedback } from './TabletClockDial';
import TabletFeedbackControls from './TabletFeedbackControls';
import { TabletActionIcon } from './TabletActionIcon';
import { tabletControlFeedback } from '../../../lib/commander/tabletFeedback';
import { tabletTournamentTitle } from '../../../lib/commander/tabletTournamentTitle';
import { qrSymbol } from '../../../lib/commander/qrSymbol';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Battery,
  BatteryCharging,
  BatteryLow,
  Bell,
  Camera,
  CameraOff,
  CheckCircle,
  Clock,
  Copy,
  ExternalLink,
  Hand,
  Loader2,
  Lock,
  Maximize2,
  MessageSquare,
  Printer,
  QrCode,
  Radio,
  RefreshCw,
  ScanLine,
  Send,
  ShieldOff,
  Tablet,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiError } from '../../../lib/commander/apiShape';
import { formatLastSeen } from '../../../lib/commander/floorAttention';
import { getDeviceCredential } from '../../../lib/commander/tabletCredentialClient';
import {
  extractLocalCredentialPairingId,
  isStandalonePwaMode,
  isTabletFullscreenOrStandalone,
  requestTabletFullscreen,
  exitTabletFullscreen,
  resolveTableAssignmentState,
} from '../../../lib/commander/tabletQuickPair';
import {
  normalizeShotClockConfig,
  computeTableBreakingOrder,
  formatTournamentCurrency,
} from '../../../lib/commander/tournamentAnalytics';
import {
  buildFloorDispatchTicket,
  evaluatePlayerPenaltyState,
  computeMixedGameRotationState,
  reconcileBreakChipCounts,
  evaluateTagTeamRosterState,
} from '../../../lib/commander/tournamentOperationsWave5';

export function extractDeviceTelemetry(device) {
  const tel = device?.telemetry && typeof device.telemetry === 'object' ? device.telemetry : {};
  const cfg = device?.config && typeof device.config === 'object' ? device.config : {};
  const rawPct = tel.battery_pct ?? device?.battery_pct ?? cfg.battery_pct ?? device?.battery_level ?? cfg.battery_level ?? null;
  let pct = null;
  if (rawPct !== null && rawPct !== undefined && rawPct !== '') {
    const n = Number(rawPct);
    if (Number.isFinite(n) && n >= 0) {
      pct = n > 0 && n <= 1 && tel.battery_pct === undefined && device?.battery_pct === undefined && cfg.battery_pct === undefined
        ? Math.round(n * 100)
        : Math.min(100, Math.round(n));
    }
  }
  const chargingRaw = tel.battery_charging ?? device?.battery_charging ?? cfg.battery_charging ?? device?.is_charging ?? cfg.is_charging;
  const charging = typeof chargingRaw === 'boolean' ? chargingRaw : null;
  const lowBattery = Boolean(
    device?.low_battery === true
    || tel.low_battery === true
    || (pct !== null && pct <= 15 && charging !== true)
  );
  const rawSync = String(tel.sync_mode ?? device?.sync_mode ?? cfg.sync_mode ?? '').trim().toLowerCase();
  const isOnline = Boolean(device?.is_online);
  const syncDegraded = Boolean(
    device?.sync_degraded === true
    || tel.sync_degraded === true
    || rawSync === 'polling'
    || rawSync === 'degraded'
  );
  let syncMode = 'offline';
  if (!isOnline || rawSync === 'offline') {
    syncMode = 'offline';
  } else if (syncDegraded) {
    syncMode = 'polling';
  } else if (rawSync === 'live' || rawSync === 'realtime' || isOnline) {
    syncMode = 'live';
  }
  const rawCam = String(tel.camera_permission ?? device?.camera_permission ?? cfg.camera_permission ?? '').trim().toLowerCase();
  const cameraPermission = ['granted', 'denied', 'prompt', 'unavailable'].includes(rawCam) ? rawCam : null;
  return {
    pct,
    charging,
    lowBattery,
    syncMode,
    syncDegraded,
    cameraPermission,
  };
}

function parseBatteryInfo(device) {
  return extractDeviceTelemetry(device);
}

function TabletQrSvg({ target, size = 180 }) {
  const symbol = useMemo(() => {
    if (!target) return null;
    try {
      return qrSymbol(String(target));
    } catch {
      return null;
    }
  }, [target]);

  if (!symbol) return null;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox={`-4 -4 ${symbol.width} ${symbol.width}`}
      shapeRendering="crispEdges"
      style={{ borderRadius: 10, display: 'block', margin: '0 auto' }}
    >
      <rect x="-4" y="-4" width={symbol.width} height={symbol.width} fill="#FFFFFF" />
      <path d={symbol.path} fill="#040D18" />
    </svg>
  );
}

function buildTabletUrl(tableNum, venueId, preview = false) {
  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const params = new URLSearchParams();
  if (venueId !== undefined && venueId !== null && venueId !== '') params.set('venue', String(venueId));
  if (preview) params.set('preview', '1');
  const qs = params.toString();
  return `${origin}/commander/tablet/${tableNum}${qs ? `?${qs}` : ''}`;
}

function formatPairCountdown(expiresAt, nowMs) {
  if (!expiresAt || !nowMs) return '';
  const targetMs = Date.parse(String(expiresAt));
  if (!Number.isFinite(targetMs)) return '';
  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function QrPairingWizardModal({
  open,
  initialTable,
  tables,
  venueId,
  onClose,
  onCopyUrl,
  onPaired,
  setToast,
}) {
  const tableNumbers = useMemo(
    () => asArray(tables).map((t) => Number(t.table_number || t.number)).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b),
    [tables]
  );
  const [selectedTable, setSelectedTable] = useState(initialTable || tableNumbers[0] || 1);
  const [minting, setMinting] = useState(false);
  const [minted, setMinted] = useState(null);
  const [nowMs, setNowMs] = useState(0);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedPairLink, setCopiedPairLink] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onPairedRef = useRef(onPaired);
  onPairedRef.current = onPaired;

  useEffect(() => {
    if (!open) return undefined;
    if (initialTable) setSelectedTable(initialTable);
    setMinted(null);
    setCopiedToken(false);
    setCopiedPairLink(false);
    const onKey = (e) => { if (e.key === 'Escape') onCloseRef.current?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, initialTable]);

  useEffect(() => {
    if (!open || !minted?.expires_at) return undefined;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [open, minted?.expires_at]);

  if (!open) return null;

  const kioskUrl = buildTabletUrl(selectedTable, venueId, false);
  const activeQrUrl = minted?.pairing_url || kioskUrl;
  const previewUrl = `/commander/tablet/${selectedTable}?venue=${encodeURIComponent(venueId || '')}&preview=1`;
  const countdownText = minted?.expires_at ? formatPairCountdown(minted.expires_at, nowMs || Date.now()) : '';
  const isExpired = Boolean(minted?.expires_at && nowMs > 0 && Date.parse(String(minted.expires_at)) <= nowMs);

  const mintPairingToken = async () => {
    setMinting(true);
    try {
      const res = await commanderFetch('/api/commander/dealer/device-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'fleet_pairing_sheet',
          venue_id: venueId,
          table_numbers: [selectedTable],
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const d = apiData(json);
        const item = asArray(d.items)[0] || asArray(d.tables)[0] || d;
        const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
        const rawUrl = String(item?.pairing_url || item?.qr_url || '').trim();
        const pairingCode = String(item?.pairing_code || '').trim();
        let pairingUrl = rawUrl && rawUrl.startsWith('/') && origin ? `${origin}${rawUrl}` : rawUrl;
        if (!pairingUrl && pairingCode) {
          const params = new URLSearchParams();
          if (venueId !== undefined && venueId !== null && venueId !== '') params.set('venue', String(venueId));
          params.set('pair', pairingCode);
          pairingUrl = `${origin}/commander/tablet/${selectedTable}?${params.toString()}`;
        }
        const resolvedExpiresAt = item?.expires_at || d.expires_at || new Date(Date.now() + 15 * 60 * 1000).toISOString();
        setMinted({
          pairing_url: pairingUrl || kioskUrl,
          pairing_code: pairingCode,
          pairing_label: item?.pairing_label || `T${String(selectedTable).padStart(2, '0')}`,
          token: pairingCode || d.token || '',
          pairing_id: item?.pairing_label || d.pairing_id || '',
          table_number: item?.table_number || selectedTable,
          expires_at: resolvedExpiresAt,
        });
        setNowMs(Date.now());
        setToast?.({ type: 'success', text: `15-Minute Pairing QR Issued For Table ${selectedTable}` });
        onPairedRef.current?.();
      } else {
        setToast?.({ type: 'error', text: apiError(json, 'Could Not Issue Pairing Token') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Issuing Pairing Token' });
    }
    setMinting(false);
  };

  const copyToken = async () => {
    const codeVal = minted?.pairing_code || minted?.token;
    if (!codeVal) return;
    try {
      await navigator.clipboard.writeText(codeVal);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      setToast?.({ type: 'error', text: 'Could Not Copy Pairing Code' });
    }
  };

  const copyPairingLink = async () => {
    try {
      await navigator.clipboard.writeText(minted?.pairing_url || kioskUrl);
      setCopiedPairLink(true);
      setToast?.({ type: 'success', text: `Pairing Link Copied For Table ${selectedTable}` });
      setTimeout(() => setCopiedPairLink(false), 2000);
    } catch {
      setToast?.({ type: 'error', text: 'Could Not Copy Pairing Link' });
    }
  };

  return (
    <div
      className="cmd-satin-scrim"
      onClick={onClose}
      style={{ fontFamily: 'var(--sd-type, system-ui, -apple-system, sans-serif)' }}
    >
      <SatinPanel
        depth="raised"
        className="cmd-satin-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 480, width: '100%', padding: 20 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <QrCode size={18} style={{ color: 'var(--sd-text, #F2F7FF)' }} aria-hidden="true" />
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#F2F7FF' }}>QR Pairing Wizard</h3>
          </div>
          <SatinButton
            variant="ghost"
            size="md"
            onClick={onClose}
            aria-label="Close Pairing Wizard"
            style={{ minHeight: 44, minWidth: 44, padding: '8px 10px' }}
          >
            <X size={18} aria-hidden="true" />
          </SatinButton>
        </div>

        <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 6 }}>
          Select Table
          <select
            value={selectedTable}
            onChange={(e) => { setSelectedTable(Number(e.target.value)); setMinted(null); }}
            style={{
              display: 'block',
              width: '100%',
              marginTop: 6,
              minHeight: 44,
              padding: '8px 12px',
              borderRadius: 8,
              border: '1px solid #445E77',
              background: '#061321',
              color: '#F2F7FF',
              fontSize: 14,
              fontWeight: 700,
            }}
          >
            {(tableNumbers.length ? tableNumbers : [selectedTable]).map((n) => (
              <option key={n} value={n}>Table {n}</option>
            ))}
          </select>
        </label>

        <div style={{ marginTop: 14, padding: 16, borderRadius: 12, background: '#061321', border: '1px solid #2A4560', textAlign: 'center' }}>
          <TabletQrSvg target={activeQrUrl} size={180} />
          <div style={{ marginTop: 10, fontSize: 12, color: '#BDD0E2', wordBreak: 'break-all' }}>
            {minted?.pairing_url ? `Signed 15-Min Pairing QR · Table ${selectedTable}` : kioskUrl}
          </div>
          <div style={{ marginTop: 6, fontSize: 11, color: '#9FB3C8' }}>
            {minted?.pairing_url
              ? `Scan On The Table Tablet Camera To Pair Table ${selectedTable} Automatically (No Staff Sign-In Needed).`
              : `Mint A 15-Minute Pairing Code Below To Scan Directly, Or Open The Kiosk Link While Signed In To Pair Table ${selectedTable}.`}
          </div>
        </div>

        <div style={{ marginTop: 14, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <SatinButton
            variant="secondary"
            size="md"
            onClick={() => onCopyUrl?.(selectedTable)}
            style={{ flex: 1, minHeight: 44 }}
          >
            <Copy size={15} aria-hidden="true" /> Copy Kiosk URL
          </SatinButton>
          <a
            href={previewUrl}
            target={isStandalonePwaMode() ? undefined : '_blank'}
            rel={isStandalonePwaMode() ? undefined : 'noopener noreferrer'}
            className="cmd-satin-btn"
            data-variant="ghost"
            style={{ flex: 1, minHeight: 44, textDecoration: 'none' }}
          >
            <ExternalLink size={15} aria-hidden="true" /> Preview Kiosk
          </a>
        </div>

        <div style={{ marginTop: 12, borderTop: '1px solid #2A4560', paddingTop: 12 }}>
          <SatinButton
            variant="primary"
            size="md"
            onClick={mintPairingToken}
            disabled={minting}
            style={{ width: '100%', minHeight: 44 }}
          >
            {minting ? <Loader2 size={15} aria-hidden="true" style={{ animation: 'spin 1s linear infinite' }} /> : <QrCode size={15} aria-hidden="true" />}
            {minting ? 'Minting Token...' : `Mint Pairing Token For Table ${selectedTable}`}
          </SatinButton>

          {minted && (
            <div style={{ marginTop: 10, padding: 10, borderRadius: 8, border: '1px solid rgba(16, 84, 174,0.45)', background: 'rgba(16, 84, 174,0.1)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>
                  Pairing QR Ready · {minted.pairing_label || `Table ${selectedTable}`}
                </div>
                {countdownText && (
                  <span
                    data-testid="qr-wizard-countdown"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '2px 8px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 800,
                      fontFamily: 'monospace',
                      background: isExpired ? 'rgba(239, 68, 68, 0.2)' : 'rgba(16, 84, 174, 0.25)',
                      color: isExpired ? '#FCA5A5' : '#F2F7FF',
                    }}
                  >
                    <Clock size={12} aria-hidden="true" />
                    {isExpired ? 'Expired' : `Expires In ${countdownText}`}
                  </span>
                )}
              </div>
              <div style={{ marginTop: 4, fontSize: 11, color: '#BDD0E2', lineHeight: 1.45 }}>
                Scan The QR Code Above With The Table Tablet Camera Or Copy The Signed Pairing Link Below. Valid For 15 Minutes.
              </div>
              <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={copyPairingLink}
                  style={{ flex: 1, minHeight: 44 }}
                >
                  {copiedPairLink ? <CheckCircle size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  {copiedPairLink ? 'Pairing Link Copied' : 'Copy Pairing Link'}
                </SatinButton>
                {(minted.pairing_code || minted.token) && (
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={copyToken}
                    style={{ flex: 1, minHeight: 44 }}
                  >
                    {copiedToken ? <CheckCircle size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                    {copiedToken ? 'Code Copied' : 'Copy Pairing Code'}
                  </SatinButton>
                )}
              </div>
            </div>
          )}
        </div>
      </SatinPanel>
    </div>
  );
}

export function RevokeConfirmModal({ target, busy, onConfirm, onClose }) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    if (!target) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !busyRef.current) onCloseRef.current?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target]);

  if (!target) return null;

  const isAll = target.scope === 'all';
  const isDevice = target.scope === 'device';
  const title = isAll
    ? 'Unpair All Devices?'
    : isDevice
      ? `Revoke Tablet ${target.pairing_label || ''}?`
      : `Revoke All Tablets On Table ${target.table_number}?`;
  const body = isAll
    ? 'Every Paired Tablet, Kiosk And TV In This Room Will Need To Be Paired Again.'
    : isDevice
      ? `Only Tablet ${target.pairing_label || ''} At Table ${target.table_number} Will Be Revoked. Every Other Tablet In The Room Stays Connected.`
      : `Every Paired Tablet Bound To Table ${target.table_number} Will Be Revoked. Other Tables In The Room Stay Connected.`;

  return (
    <div
      className="cmd-satin-scrim"
      onClick={() => { if (!busy) onClose?.(); }}
      style={{ fontFamily: 'var(--sd-type, system-ui, -apple-system, sans-serif)' }}
    >
      <SatinPanel
        depth="raised"
        className="cmd-satin-sheet"
        data-tone="danger"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 420, width: '100%', padding: 20 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <AlertTriangle size={20} color="#FCA5A5" aria-hidden="true" />
          <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#F2F7FF' }}>{title}</h3>
        </div>
        <p style={{ margin: '0 0 18px', fontSize: 13, color: '#BDD0E2', lineHeight: 1.5 }}>{body}</p>
        <div style={{ display: 'flex', gap: 10 }}>
          <SatinButton
            variant="secondary"
            size="md"
            disabled={busy}
            onClick={onClose}
            style={{ flex: 1, minHeight: 44 }}
          >
            Cancel
          </SatinButton>
          <SatinButton
            variant="danger"
            size="md"
            disabled={busy}
            onClick={onConfirm}
            style={{ flex: 1, minHeight: 44 }}
          >
            {busy ? 'Revoking...' : isAll ? 'Unpair All Devices' : 'Revoke Tablet'}
          </SatinButton>
        </div>
      </SatinPanel>
    </div>
  );
}

export function ReassignTabletModal({ target, tables, busy, result = null, onConfirm, onClose, setToast }) {
  const tableNumbers = useMemo(
    () => asArray(tables).map((t) => Number(t.table_number || t.number)).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b),
    [tables]
  );
  const destinationTables = useMemo(
    () => tableNumbers.filter((n) => n !== Number(target?.from_table)),
    [tableNumbers, target?.from_table]
  );
  const firstAlternative = destinationTables[0] ?? '';
  const [toTable, setToTable] = useState(firstAlternative);
  const [nowMs, setNowMs] = useState(0);
  const [copiedLink, setCopiedLink] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const tableNumbersRef = useRef(tableNumbers);
  tableNumbersRef.current = tableNumbers;

  useEffect(() => {
    if (!target) return undefined;
    const nums = tableNumbersRef.current.filter((n) => n !== Number(target.from_table));
    setToTable(nums[0] ?? '');
    setCopiedLink(false);
    const onKey = (e) => { if (e.key === 'Escape' && !busyRef.current) onCloseRef.current?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target]);

  useEffect(() => {
    if (!result?.expires_at) return undefined;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [result?.expires_at]);

  if (!target) return null;

  const isSameTable = !toTable || Number(toTable) === Number(target.from_table);
  const countdownText = result?.expires_at ? formatPairCountdown(result.expires_at, nowMs || Date.now()) : '';
  const isExpired = Boolean(result?.expires_at && nowMs > 0 && Date.parse(String(result.expires_at)) <= nowMs);

  const copyReassignLink = async () => {
    if (!result?.pairing_url) return;
    try {
      await navigator.clipboard.writeText(result.pairing_url);
      setCopiedLink(true);
      setToast?.({ type: 'success', text: `Pairing Link Copied For Table ${result.to_table}` });
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setToast?.({ type: 'error', text: 'Could Not Copy Pairing Link' });
    }
  };

  return (
    <div
      className="cmd-satin-scrim"
      onClick={() => { if (!busy) onClose?.(); }}
      style={{ fontFamily: 'var(--sd-type, system-ui, -apple-system, sans-serif)' }}
    >
      <SatinPanel
        depth="raised"
        className="cmd-satin-sheet"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 440, width: '100%', padding: 20 }}
      >
        {result ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <QrCode size={18} style={{ color: 'var(--sd-text, #F2F7FF)' }} aria-hidden="true" />
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#F2F7FF' }}>
                  Pair Reassigned Tablet To Table {result.to_table}
                </h3>
              </div>
              {countdownText && (
                <span
                  data-testid="reassign-pairing-countdown"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 8px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 800,
                    fontFamily: 'monospace',
                    background: isExpired ? 'rgba(239, 68, 68, 0.2)' : 'rgba(16, 84, 174, 0.25)',
                    color: isExpired ? '#FCA5A5' : '#F2F7FF',
                  }}
                >
                  <Clock size={12} aria-hidden="true" />
                  {isExpired ? 'Expired' : `Expires In ${countdownText}`}
                </span>
              )}
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 13, color: '#BDD0E2', lineHeight: 1.5 }}>
              Table {target.from_table} Pairing Was Revoked. Scan This QR Code On The Tablet Camera To Pair It To Table {result.to_table} Within 15 Minutes.
            </p>
            {result.pairing_url && (
              <div style={{ marginBottom: 14, padding: 14, borderRadius: 12, background: '#061321', border: '1px solid #2A4560', textAlign: 'center' }}>
                <TabletQrSvg target={result.pairing_url} size={180} />
                <div style={{ marginTop: 8, fontSize: 11, color: '#BDD0E2' }}>
                  Signed Pairing QR For Table {result.to_table}
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {result.pairing_url && (
                <SatinButton
                  variant="primary"
                  size="md"
                  onClick={copyReassignLink}
                  style={{ flex: 1, minHeight: 44 }}
                >
                  {copiedLink ? <CheckCircle size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  {copiedLink ? 'Pairing Link Copied' : 'Copy Pairing Link'}
                </SatinButton>
              )}
              <SatinButton
                variant="secondary"
                size="md"
                onClick={onClose}
                style={{ flex: 1, minHeight: 44 }}
              >
                Done
              </SatinButton>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <ArrowRightLeft size={18} style={{ color: 'var(--sd-text, #F2F7FF)' }} aria-hidden="true" />
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#F2F7FF' }}>
                Reassign Table {target.from_table} Tablet
              </h3>
            </div>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: '#BDD0E2', lineHeight: 1.5 }}>
              Revokes The Prior Pairing For Tablet {target.pairing_label || ''} And Issues A Fresh Pairing QR For The Destination Table.
            </p>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#BDD0E2', marginBottom: 16 }}>
              Destination Table
              <select
                value={toTable}
                onChange={(e) => setToTable(Number(e.target.value))}
                disabled={destinationTables.length === 0}
                style={{
                  display: 'block',
                  width: '100%',
                  marginTop: 6,
                  minHeight: 44,
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: '1px solid #445E77',
                  background: '#061321',
                  color: '#F2F7FF',
                  fontSize: 14,
                  fontWeight: 700,
                }}
              >
                {destinationTables.length === 0 ? (
                  <option value="">No Other Tables Available</option>
                ) : (
                  destinationTables.map((n) => (
                    <option key={n} value={n}>Table {n}</option>
                  ))
                )}
              </select>
            </label>
            <div style={{ display: 'flex', gap: 10 }}>
              <SatinButton
                variant="secondary"
                size="md"
                disabled={busy}
                onClick={onClose}
                style={{ flex: 1, minHeight: 44 }}
              >
                Cancel
              </SatinButton>
              <SatinButton
                variant="primary"
                size="md"
                disabled={busy || isSameTable || destinationTables.length === 0}
                onClick={() => onConfirm?.({ ...target, to_table: Number(toTable) })}
                style={{ flex: 1, minHeight: 44 }}
              >
                {busy ? 'Reassigning...' : toTable ? `Move To Table ${toTable}` : 'Move Table'}
              </SatinButton>
            </div>
          </>
        )}
      </SatinPanel>
    </div>
  );
}

function extractGlobalTimeBankBonus(settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const raw = s.global_time_bank_grants ?? s.shot_clock?.global_time_bank_grants;
  if (raw == null) return 0;
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  if (Array.isArray(raw)) {
    return raw.reduce((sum, item) => {
      if (typeof item === 'number') return sum + (Number.isFinite(item) ? Math.max(0, Math.round(item)) : 0);
      const amt = Number(item?.amount ?? item?.chips ?? item?.count ?? 1);
      return sum + (Number.isFinite(amt) ? Math.max(0, Math.round(amt)) : 0);
    }, 0);
  }
  if (typeof raw === 'object') {
    if (Array.isArray(raw.grants)) {
      return extractGlobalTimeBankBonus({ global_time_bank_grants: raw.grants });
    }
    const total = Number(raw.total ?? raw.amount ?? raw.chips ?? raw.count ?? 0);
    return Number.isFinite(total) ? Math.max(0, Math.round(total)) : 0;
  }
  return 0;
}

function normalizeWave5Penalties(raw) {
  if (Array.isArray(raw)) return raw.filter((item) => item && typeof item === 'object');
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.active_penalties)) return raw.active_penalties.filter((item) => item && typeof item === 'object');
    if (Array.isArray(raw.penalties)) return raw.penalties.filter((item) => item && typeof item === 'object');
    return Object.values(raw).filter((item) => item && typeof item === 'object');
  }
  return [];
}

function isPenaltyActiveRecord(pen) {
  if (!pen || typeof pen !== 'object') return false;
  if (pen.active === false || pen.is_active === false) return false;
  const st = String(pen.status || '').trim().toLowerCase();
  if (['cleared', 'expired', 'resolved', 'completed', 'cancelled', 'canceled'].includes(st)) return false;
  return true;
}

function matchPenaltyToSeat(seat, penalties, tableNum) {
  const seatNum = Number(seat?.seat_number);
  const seatIds = [seat?.player_id, seat?.entry_id, seat?.id]
    .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
    .map((v) => String(v).trim());
  const seatName = String(seat?.player_name || seat?.name || '').trim().toLowerCase();

  for (const pen of penalties) {
    if (!isPenaltyActiveRecord(pen)) continue;
    const penTable = Number(pen.table_number);
    if (Number.isInteger(penTable) && penTable > 0 && Number.isInteger(tableNum) && tableNum > 0 && penTable !== tableNum) {
      continue;
    }
    const penSeat = Number(pen.seat_number);
    if (Number.isInteger(penSeat) && penSeat > 0 && Number.isInteger(seatNum) && seatNum > 0 && penSeat === seatNum) {
      return pen;
    }
    const penIds = [pen.player_id, pen.entry_id]
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .map((v) => String(v).trim());
    if (penIds.length > 0 && seatIds.some((idVal) => penIds.includes(idVal))) {
      return pen;
    }
    const penName = String(pen.player_name || pen.name || '').trim().toLowerCase();
    if (penName && seatName && penName === seatName) {
      return pen;
    }
  }
  return null;
}

function resolveWave5TagTeamRoster(wave5Telemetry, settings, tableNum) {
  const tNum = Number(tableNum) || 0;
  const teamKey = `table-${tNum || 1}`;
  const sources = [
    wave5Telemetry?.tag_team_rosters,
    settings?.wave5_tag_team?.rosters,
    settings?.wave5_tag_team,
    settings?.tag_team?.rosters,
    settings?.tag_team,
    settings?.wave5?.tag_team,
  ];
  for (const src of sources) {
    if (!src) continue;
    if (Array.isArray(src)) {
      const match = src.find(
        (r) => r && typeof r === 'object' && (
          String(r.team_id || '') === teamKey
          || (tNum > 0 && Number(r.table_number) === tNum)
        )
      ) || src.find((r) => r && typeof r === 'object' && Array.isArray(r.members) && r.members.length >= 2);
      if (match) return match;
    } else if (typeof src === 'object') {
      if (src[teamKey] && typeof src[teamKey] === 'object') return src[teamKey];
      if (tNum > 0 && src[String(tNum)] && typeof src[String(tNum)] === 'object') return src[String(tNum)];
      if (Array.isArray(src.teams)) {
        const match = src.teams.find(
          (r) => r && typeof r === 'object' && (
            String(r.team_id || '') === teamKey
            || (tNum > 0 && Number(r.table_number) === tNum)
          )
        ) || src.teams[0];
        if (match) return match;
      }
      if (Array.isArray(src.members) || src.active_member_id || Array.isArray(src.swap_history)) {
        return src;
      }
    }
  }
  return null;
}

async function readCompactBagPhotoProof(file, tableNum) {
  const cleanName = String(file?.name || 'bag.jpg').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 36);
  const sizeBytes = Number(file?.size) || 0;
  const modMs = Number(file?.lastModified) || 0;
  const fallbackFingerprint = async () => {
    try {
      if (typeof file?.arrayBuffer === 'function' && typeof crypto !== 'undefined' && crypto.subtle?.digest) {
        const buf = await file.arrayBuffer();
        const hashBuf = await crypto.subtle.digest('SHA-256', buf);
        const hex = Array.from(new Uint8Array(hashBuf)).slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
        return `BAGPROOF-T${tableNum || '0'}-${hex}-${sizeBytes}B-${cleanName}`;
      }
    } catch { /* fall through to metadata fingerprint */ }
    return `BAGPROOF-T${tableNum || '0'}-${sizeBytes}B-${modMs}-${cleanName}`;
  };

  if (typeof FileReader === 'undefined') {
    return fallbackFingerprint();
  }

  const rawDataUrl = await new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    } catch {
      resolve('');
    }
  });

  if (rawDataUrl && rawDataUrl.startsWith('data:image/') && typeof document !== 'undefined' && typeof Image !== 'undefined') {
    const thumb = await new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            const maxDim = 320;
            const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round((img.width || maxDim) * scale));
            canvas.height = Math.max(1, Math.round((img.height || maxDim) * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx) { resolve(''); return; }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const compact = canvas.toDataURL('image/jpeg', 0.65);
            resolve(compact && compact.length <= 48000 ? compact : '');
          } catch {
            resolve('');
          }
        };
        img.onerror = () => resolve('');
        img.src = rawDataUrl;
      } catch {
        resolve('');
      }
    });
    if (thumb) return thumb;
  }

  if (rawDataUrl && rawDataUrl.length <= 48000) {
    return rawDataUrl;
  }
  return fallbackFingerprint();
}

/**
 * Fullscreen Table Overlays (Quick-Action Tray, Call Clock, Shot Clock,
 * Tournament Clock, Lock/Unlock Controls, Move Banner) extracted from
 * pages/commander/table-tablets.js to keep initial page hydration slim.
 */
export function FullscreenTableChrome({
  theme,
  venueName,
  headerGameName,
  fullscreenTable,
  lockedTable,
  isTournamentTable,
  haptic,
  lockToTable,
  setFullscreenTable,
  setShowPinModal,
  setPinValue,
  setPinError,
  callFloorId,
  callFloorStatus,
  callFloorSending,
  setCallFloorSending,
  setCallFloorStatus,
  setCallFloorId,
  prevTableNumRef,
  venueId,
  commanderFetchFn,
  parseApiResponse,
  broadcastChange,
  setToast,
  trayBusy,
  highHandModal,
  hhBusy,
  sendTrayFloorCall,
  sendTrayFoodRequest,
  setHhPlayerName,
  setHhDescription,
  setHighHandModal,
  showTournamentClock,
  lockedTournamentId,
  setLockedTournamentId,
  setShowTournamentClock,
  adjustTime,
  onStacksSaved,
  roomStyle,
  shotClockCollapsed,
  setShotClockCollapsed,
  toast,
  onPrintMoveSlip,
  movingPlayer,
  setMovingPlayer,
  renderTableVisual,
}) {
  const fullscreenTableNum = fullscreenTable ? (fullscreenTable.table_number || fullscreenTable.number) : null;
  const tournamentData = fullscreenTable?._tournamentData || {};
  const tournamentSettings = tournamentData.settings && typeof tournamentData.settings === 'object'
    ? tournamentData.settings
    : {};
  const tournamentStatus = String(tournamentData.status || fullscreenTable?.tournament?.status || '').toLowerCase();
  const shotClockCfg = useMemo(
    () => normalizeShotClockConfig(tournamentData),
    [tournamentData]
  );
  const fleetShotClockActive = Boolean(
    tournamentSettings.fleet_shot_clock_active
    || tournamentSettings.shot_clock?.fleet_shot_clock_active
  );
  const globalTimeBankBonus = useMemo(
    () => extractGlobalTimeBankBonus(tournamentSettings),
    [tournamentSettings]
  );
  const effectiveShotClockEnabled = Boolean(shotClockCfg.enabled);
  const tournamentClockPaused = Boolean(
    fullscreenTable?.tournament_id
    && (
      tournamentStatus === 'paused'
      || tournamentStatus === 'break'
      || tournamentData.clock?.clock_state?.status === 'paused'
      || tournamentData.clock_state?.status === 'paused'
      || tournamentData.is_paused === true
      || tournamentData.paused === true
      || tournamentData.alerts?.on_break
      || tournamentData.on_break
    )
  );
  const shotClockCouplePause = Boolean(
    tournamentSettings.shot_clock_couple_pause !== false
    && tournamentSettings.shot_clock?.couple_pause !== false
  );
  const shotClock = useTabletCountdown(JSON.stringify([venueId, fullscreenTableNum, fullscreenTable?.tournament_id]));
  const shotClockSeconds = shotClock.remaining;
  useTabletClockFeedback(shotClockSeconds, shotClock.phase === 'running' || shotClock.phase === 'expired', shotClock.cycle);
  useEffect(() => {
    if (!effectiveShotClockEnabled) { shotClock.clear(); setShotClockCollapsed(false); }
  }, [effectiveShotClockEnabled, shotClock.clear, setShotClockCollapsed]);
  useEffect(() => {
    if (effectiveShotClockEnabled && tournamentClockPaused && shotClockCouplePause && shotClock.phase === 'running') {
      shotClock.pause();
    }
  }, [effectiveShotClockEnabled, tournamentClockPaused, shotClockCouplePause, shotClock.phase, shotClock.pause]);
  const baseTimeBankChips = shotClockCfg.time_bank_chips + globalTimeBankBonus;
  const [seatTimeBanks, setSeatTimeBanks] = useState({});
  const [selectedTimeBankSeat, setSelectedTimeBankSeat] = useState(null);
  const prevGlobalGrantRef = useRef({ tid: null, bonus: 0 });
  const prevFleetActiveRef = useRef({ tid: null, active: false });

  const [h4hComplete, setH4hComplete] = useState(false);
  const [h4hBusy, setH4hBusy] = useState(false);
  const [breakReady, setBreakReady] = useState({
    dealer_seated: false,
    color_up_verified: false,
    bags_unbagged: false,
  });
  const [breakReadyBusy, setBreakReadyBusy] = useState(false);
  const [tournamentToolsOpen, setTournamentToolsOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(() => (
    typeof document !== 'undefined' ? isTabletFullscreenOrStandalone(document, window) : true
  ));

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;
    const syncFs = () => setIsFullscreen(isTabletFullscreenOrStandalone(document, window));
    syncFs();
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    window.addEventListener('resize', syncFs);
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
      window.removeEventListener('resize', syncFs);
    };
  }, []);

  const [momentStripOpen, setMomentStripOpen] = useState(false);
  const [momentSeatNum, setMomentSeatNum] = useState('');
  const [momentBusyKey, setMomentBusyKey] = useState('');
  const [bagProofOpen, setBagProofOpen] = useState(false);
  const [bagProofEntryId, setBagProofEntryId] = useState('');
  const [bagProofSeal, setBagProofSeal] = useState('');
  const [bagProofChips, setBagProofChips] = useState('');
  const [bagProofPhotoRef, setBagProofPhotoRef] = useState('');
  const [bagProofDealerBadge, setBagProofDealerBadge] = useState('');
  const [bagProofPlayerPin, setBagProofPlayerPin] = useState('');
  const [bagProofBusy, setBagProofBusy] = useState(false);

  // Wave 5 Table Action Bar state
  const [wave5BarOpen, setWave5BarOpen] = useState(false);
  const [wave5Busy, setWave5Busy] = useState('');
  const [wave5MixedHand, setWave5MixedHand] = useState(1);
  const [wave5TagTeamIdx, setWave5TagTeamIdx] = useState(0);
  const [wave5TagSwaps, setWave5TagSwaps] = useState([]);

  // Never leave a previous table's actions exposed after a kiosk handoff.
  useEffect(() => {
    setTournamentToolsOpen(false);
    setWave5BarOpen(false);
  }, [fullscreenTableNum, fullscreenTable?.tournament_id, lockedTable]);
  useEffect(() => {
    if (!tournamentToolsOpen) setWave5BarOpen(false);
  }, [tournamentToolsOpen]);

  useEffect(() => {
    setSeatTimeBanks({});
    setSelectedTimeBankSeat(null);
    prevGlobalGrantRef.current = { tid: fullscreenTable?.tournament_id || null, bonus: globalTimeBankBonus };
    prevFleetActiveRef.current = { tid: fullscreenTable?.tournament_id || null, active: fleetShotClockActive };
  }, [fullscreenTableNum, fullscreenTable?.tournament_id, shotClockCfg.time_bank_chips]);

  // Apply live global TD +N time-bank refills to already-tracked seats without resetting spent chips
  useEffect(() => {
    const tid = fullscreenTable?.tournament_id || null;
    if (!tid) return;
    const prev = prevGlobalGrantRef.current;
    if (prev.tid === tid && globalTimeBankBonus > prev.bonus) {
      const delta = globalTimeBankBonus - prev.bonus;
      setSeatTimeBanks((curr) => {
        const next = {};
        for (const [k, v] of Object.entries(curr)) {
          next[k] = Number(v || 0) + delta;
        }
        return next;
      });
      setToast?.({ type: 'success', text: `TD Granted +${delta} Global Time Bank Chip${delta === 1 ? '' : 's'} To All Seats` });
    }
    prevGlobalGrantRef.current = { tid, bonus: globalTimeBankBonus };
  }, [fullscreenTable?.tournament_id, globalTimeBankBonus, setToast]);

  // Sync live global TD fleet shot clock activation
  useEffect(() => {
    const tid = fullscreenTable?.tournament_id || null;
    if (!tid) return;
    const prev = prevFleetActiveRef.current;
    if (prev.tid === tid && !prev.active && fleetShotClockActive) {
      setToast?.({ type: 'success', text: 'TD Activated Fleet Shot Clock For All Tables' });
    }
    prevFleetActiveRef.current = { tid, active: fleetShotClockActive };
  }, [fullscreenTable?.tournament_id, fleetShotClockActive, setToast]);

  // Sync H4H completed status, break-end readiness, mixed-game rotation & tag-team roster from tournament data
  const wave5Telemetry = useMemo(
    () => (
      tournamentData.wave5_telemetry
      || tournamentData.clock?.wave5_telemetry
      || tournamentSettings.wave5_telemetry
      || {}
    ),
    [tournamentData.wave5_telemetry, tournamentData.clock?.wave5_telemetry, tournamentSettings.wave5_telemetry]
  );

  const wave5TagTeamRoster = useMemo(
    () => resolveWave5TagTeamRoster(wave5Telemetry, tournamentSettings, fullscreenTableNum),
    [wave5Telemetry, tournamentSettings, fullscreenTableNum]
  );

  useEffect(() => {
    if (!fullscreenTableNum) return;
    const tNum = Number(fullscreenTableNum);
    const h4hCompleted = asArray(
      tournamentData.hand_for_hand_state?.completed_tables
      || tournamentSettings.hand_for_hand_state?.completed_tables
    ).map(Number);
    setH4hComplete(h4hCompleted.includes(tNum));

    const savedReady = tournamentSettings.break_readiness?.[String(tNum)]
      || tournamentData.clock?.clock_state?.break_readiness?.[String(tNum)]
      || null;
    if (savedReady && typeof savedReady === 'object') {
      setBreakReady({
        dealer_seated: Boolean(savedReady.dealer_seated),
        color_up_verified: Boolean(savedReady.color_up_verified),
        bags_unbagged: Boolean(savedReady.bags_unbagged),
      });
    }
    const mgHand = Number(
      wave5Telemetry.mixed_game_rotation?.current_hand_number
      ?? tournamentSettings.wave5_mixed_game?.current_hand_number
      ?? tournamentSettings.mixed_game?.current_hand_number
      ?? tournamentSettings.wave5?.mixed_game?.current_hand_number
      ?? tournamentData.mixed_game?.current_hand_number
    );
    if (Number.isFinite(mgHand) && mgHand >= 1) {
      setWave5MixedHand(mgHand);
    }
    if (wave5TagTeamRoster) {
      const rosterMembers = asArray(wave5TagTeamRoster.members);
      if (wave5TagTeamRoster.active_member_id && rosterMembers.length > 0) {
        const idx = rosterMembers.findIndex((m) => String(m?.id) === String(wave5TagTeamRoster.active_member_id));
        if (idx >= 0) setWave5TagTeamIdx(idx);
      }
      if (Array.isArray(wave5TagTeamRoster.swap_history)) {
        setWave5TagSwaps(wave5TagTeamRoster.swap_history);
      }
    }
  }, [
    fullscreenTableNum,
    tournamentData.hand_for_hand_state,
    tournamentSettings.hand_for_hand_state,
    tournamentSettings.break_readiness,
    tournamentData.clock?.clock_state?.break_readiness,
    wave5Telemetry.mixed_game_rotation?.current_hand_number,
    tournamentSettings.wave5_mixed_game?.current_hand_number,
    tournamentSettings.mixed_game?.current_hand_number,
    tournamentSettings.wave5?.mixed_game?.current_hand_number,
    tournamentData.mixed_game?.current_hand_number,
    wave5TagTeamRoster,
  ]);

  const fullscreenSeats = useMemo(() => {
    if (!fullscreenTable) return [];
    const tNum = Number(fullscreenTable.table_number || fullscreenTable.number);
    const direct = asArray(fullscreenTable.players).length > 0
      ? asArray(fullscreenTable.players)
      : asArray(fullscreenTable.seats);
    if (direct.length > 0) return direct;
    const tbls = asArray(fullscreenTable._tournamentData?.tables);
    const match = tbls.find((t) => Number(t.table_number ?? t.number) === tNum);
    return asArray(match?.players);
  }, [fullscreenTable]);

  const isNextToBreak = useMemo(() => {
    if (!fullscreenTable || !isTournamentTable(fullscreenTable)) return false;
    const tNum = Number(fullscreenTable.table_number || fullscreenTable.number);
    const td = fullscreenTable._tournamentData;
    if (fullscreenTable.is_next_to_break === true) return true;
    if (Number(td?.next_to_break_table) === tNum) return true;
    const bOrder = asArray(td?.breaking_order || td?.alerts?.breaking_order || td?.clock?.breaking_order);
    if (bOrder.length > 0) {
      const first = bOrder[0];
      const firstNum = typeof first === 'object' ? Number(first?.table_number ?? first?.number) : Number(first);
      if (firstNum === tNum) return true;
    }
    const tbls = asArray(td?.tables);
    if (tbls.length > 1) {
      const order = computeTableBreakingOrder(tbls);
      if (order[0]?.table_number === tNum) return true;
    }
    return false;
  }, [fullscreenTable, isTournamentTable]);

  const getSeatTimeBanksLeft = useCallback((seatNum) => {
    const key = String(seatNum);
    if (Object.prototype.hasOwnProperty.call(seatTimeBanks, key)) {
      return seatTimeBanks[key];
    }
    return baseTimeBankChips;
  }, [seatTimeBanks, baseTimeBankChips]);

  const spendSeatTimeBank = useCallback((seatNum) => {
    const key = String(seatNum);
    const current = Object.prototype.hasOwnProperty.call(seatTimeBanks, key)
      ? seatTimeBanks[key]
      : baseTimeBankChips;
    if (current <= 0) return;
    haptic?.();
    const addSecs = shotClockCfg.time_bank_seconds || 30;
    setSeatTimeBanks((prev) => ({ ...prev, [key]: Math.max(0, current - 1) }));
    setSelectedTimeBankSeat(seatNum);
    if (shotClock.remaining === null) shotClock.start(shotClockCfg.seconds + addSecs);
    else shotClock.extend(addSecs);
    setToast?.({ type: 'success', text: `Seat ${seatNum} Used +${addSecs}s Time Bank (${current - 1} Left)` });
  }, [seatTimeBanks, baseTimeBankChips, shotClockCfg, haptic, shotClock.remaining, shotClock.start, shotClock.extend, setToast]);

  const handleToggleFullscreenH4h = useCallback(async () => {
    const tid = fullscreenTable?.tournament_id;
    const tNum = Number(fullscreenTableNum);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || h4hBusy) return;
    haptic?.();
    const nextAction = h4hComplete ? 'table_in_progress' : 'table_complete';
    setH4hBusy(true);
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/hand-for-hand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: nextAction, table_number: tNum }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success) {
        const nextComplete = nextAction === 'table_complete';
        setH4hComplete(nextComplete);
        broadcastChange?.('tournaments');
        setToast?.({
          type: 'success',
          text: nextComplete ? `Table ${tNum} Hand Complete` : `Table ${tNum} Hand In Progress`,
        });
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Hand-For-Hand Update Failed') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Updating Hand-For-Hand' });
    } finally {
      setH4hBusy(false);
    }
  }, [fullscreenTable?.tournament_id, fullscreenTableNum, h4hBusy, h4hComplete, haptic, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleToggleFullscreenBreakReady = useCallback(async (field) => {
    const tid = fullscreenTable?.tournament_id;
    const tNum = Number(fullscreenTableNum);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || breakReadyBusy) return;
    haptic?.('light');
    const prev = breakReady;
    const next = { ...prev, [field]: !prev[field] };
    const allReady = Boolean(next.dealer_seated && next.color_up_verified && next.bags_unbagged);
    setBreakReady(next);
    setBreakReadyBusy(true);
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'table_break_ready',
          table_number: tNum,
          dealer_seated: next.dealer_seated,
          color_up_verified: next.color_up_verified,
          bags_unbagged: next.bags_unbagged,
          ready: allReady,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success) {
        broadcastChange?.('tournaments');
        if (allReady) {
          setToast?.({ type: 'success', text: `Table ${tNum} Break-End Readiness Confirmed` });
        }
      } else {
        setBreakReady(prev);
        setToast?.({ type: 'error', text: apiError(j, 'Break Readiness Sync Failed') });
      }
    } catch {
      setBreakReady(prev);
      setToast?.({ type: 'error', text: 'Network Error Updating Break Readiness' });
    } finally {
      setBreakReadyBusy(false);
    }
  }, [fullscreenTable?.tournament_id, fullscreenTableNum, breakReadyBusy, breakReady, haptic, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleTagFullscreenFeatureMoment = useCallback(async (momentType, label) => {
    const tid = fullscreenTable?.tournament_id;
    const tNum = Number(fullscreenTableNum);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || momentBusyKey) return;
    haptic?.();
    const matchedSeat = momentSeatNum
      ? fullscreenSeats.find((p) => String(p?.seat_number) === String(momentSeatNum))
      : null;
    setMomentBusyKey(momentType);
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'tag_feature_moment',
          moment_type: momentType,
          label,
          summary: `${label} At Table ${tNum}${matchedSeat?.player_name ? ` (${matchedSeat.player_name})` : ''}`,
          table_number: tNum,
          seat_number: matchedSeat?.seat_number ?? (momentSeatNum ? Number(momentSeatNum) : null),
          player_name: matchedSeat?.player_name || null,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        broadcastChange?.('tournaments');
        setToast?.({
          type: 'success',
          text: `Tagged ${label} On Table ${tNum}${matchedSeat?.player_name ? ` (${matchedSeat.player_name})` : ''}`,
        });
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Could Not Tag Feature Moment') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Tagging Feature Moment' });
    } finally {
      setMomentBusyKey('');
    }
  }, [fullscreenTable?.tournament_id, fullscreenTableNum, momentBusyKey, momentSeatNum, fullscreenSeats, haptic, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleFullscreenBagPhotoAttach = useCallback(async (e) => {
    const file = e?.target?.files?.[0];
    if (!file) return;
    const proof = await readCompactBagPhotoProof(file, fullscreenTableNum);
    setBagProofPhotoRef(proof);
  }, [fullscreenTableNum]);

  const handleSubmitFullscreenBagProof = useCallback(async (e) => {
    e?.preventDefault?.();
    const tid = fullscreenTable?.tournament_id;
    const tNum = Number(fullscreenTableNum);
    if (!tid || bagProofBusy) return;
    if (!bagProofDealerBadge.trim()) {
      setToast?.({ type: 'error', text: 'Enter Dealer Badge Or PIN To Sign Off.' });
      return;
    }
    if (!/^\d{4}$/.test(bagProofPlayerPin.trim())) {
      setToast?.({ type: 'error', text: 'Enter Player 4-Digit Confirmation PIN.' });
      return;
    }
    const activeIds = fullscreenSeats
      .map((s) => s?.entry_id || s?.id)
      .filter((v) => typeof v === 'string' && v.trim().length > 0);
    const entryIds = bagProofEntryId ? [bagProofEntryId] : activeIds;
    const cleanedPhotoRef = bagProofPhotoRef.trim();
    const isDataUrl = cleanedPhotoRef.startsWith('data:image/');
    setBagProofBusy(true);
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/bag-and-tag`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(entryIds.length > 0 ? { entry_ids: entryIds } : {}),
          table_number: Number.isInteger(tNum) ? tNum : undefined,
          bag_seal_number: bagProofSeal.trim() || undefined,
          verified_chips: bagProofChips ? Number(bagProofChips) : undefined,
          bag_photo_ref: cleanedPhotoRef || undefined,
          photo_proof_ref: cleanedPhotoRef || undefined,
          ...(isDataUrl ? { bag_photo_data_url: cleanedPhotoRef } : {}),
          dealer_verified_by: bagProofDealerBadge.trim(),
          dealer_badge: bagProofDealerBadge.trim(),
          player_confirmed: true,
          player_pin_confirm: bagProofPlayerPin.trim(),
          dual_pin_verified: true,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        broadcastChange?.('tournaments');
        setBagProofOpen(false);
        setBagProofPlayerPin('');
        setToast?.({ type: 'success', text: `Bag Photo Proof & Dual-PIN Sign-Off Recorded For Table ${tNum}` });
        onStacksSaved?.();
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Bag-And-Tag Sign-Off Failed') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Submitting Bag-And-Tag Proof' });
    } finally {
      setBagProofBusy(false);
    }
  }, [fullscreenTable?.tournament_id, fullscreenTableNum, bagProofBusy, bagProofDealerBadge, bagProofPlayerPin, bagProofEntryId, bagProofSeal, bagProofChips, bagProofPhotoRef, fullscreenSeats, commanderFetchFn, parseApiResponse, broadcastChange, setToast, onStacksSaved]);

  const wave5MixedCfg = wave5Telemetry.mixed_game_rotation
    || tournamentSettings.wave5_mixed_game
    || tournamentSettings.mixed_game
    || tournamentSettings.wave5?.mixed_game
    || tournamentData.mixed_game
    || {};
  const wave5MixedState = useMemo(() => computeMixedGameRotationState({
    rotationKey: wave5MixedCfg.rotation_key || wave5MixedCfg.rotationKey || tournamentSettings.game_variant || 'horse',
    customGames: Array.isArray(wave5MixedCfg.custom_games || wave5MixedCfg.games) ? (wave5MixedCfg.custom_games || wave5MixedCfg.games) : null,
    mode: wave5MixedCfg.mode || 'hands',
    handsPerGame: Number(wave5MixedCfg.hands_per_game ?? wave5MixedCfg.handsPerGame ?? 8) || 8,
    minutesPerGame: Number(wave5MixedCfg.minutes_per_game ?? wave5MixedCfg.minutesPerGame ?? 30) || 30,
    currentHandNumber: wave5MixedHand,
    elapsedMinutes: Number(wave5MixedCfg.elapsed_minutes ?? wave5MixedCfg.elapsedMinutes ?? 0) || 0,
    dealerSelectedGame: wave5MixedCfg.dealer_selected_game || wave5MixedCfg.dealerSelectedGame || '',
  }), [wave5MixedCfg, tournamentSettings.game_variant, wave5MixedHand]);

  const wave5ActivePenalties = useMemo(() => {
    const telemetryPens = normalizeWave5Penalties(wave5Telemetry.active_penalties);
    const settingsPens = normalizeWave5Penalties(tournamentSettings.wave5_penalties);
    return telemetryPens.length > 0 ? telemetryPens : settingsPens;
  }, [wave5Telemetry.active_penalties, tournamentSettings.wave5_penalties]);

  const wave5PenalizedSeats = useMemo(() => {
    const tNum = Number(fullscreenTableNum) || 0;
    const out = [];
    const seenKeys = new Set();
    for (const seat of fullscreenSeats) {
      const pen = seat?.penalty
        || seat?.active_penalty
        || seat?.metadata?.penalty
        || matchPenaltyToSeat(seat, wave5ActivePenalties, tNum);
      if (!pen || !isPenaltyActiveRecord(pen)) continue;
      const evalState = evaluatePlayerPenaltyState({
        penaltyType: pen.penalty_type || pen.type || '1_orbit',
        tableSeats: Number(fullscreenTable?.max_seats || 9),
        handsElapsed: Number(pen.hands_elapsed || 0),
        startedAtMs: Number(pen.started_at_ms || (pen.started_at ? Date.parse(pen.started_at) : 0)) || 0,
        priorPenaltyCount: Number(pen.prior_penalty_count || 0),
        reason: pen.reason || '',
      });
      if (evalState.is_active) {
        const key = `${seat.seat_number ?? ''}:${String(seat.player_name || '').toLowerCase()}`;
        seenKeys.add(key);
        out.push({
          seatNumber: seat.seat_number,
          playerName: seat.player_name || `Seat ${seat.seat_number}`,
          banner: evalState.sitting_out_banner,
        });
      }
    }
    for (const pen of wave5ActivePenalties) {
      if (!isPenaltyActiveRecord(pen)) continue;
      const penTable = Number(pen.table_number);
      if (Number.isInteger(penTable) && penTable > 0 && tNum > 0 && penTable !== tNum) continue;
      const key = `${pen.seat_number ?? ''}:${String(pen.player_name || '').toLowerCase()}`;
      if (seenKeys.has(key)) continue;
      const evalState = evaluatePlayerPenaltyState({
        penaltyType: pen.penalty_type || pen.type || '1_orbit',
        tableSeats: Number(fullscreenTable?.max_seats || 9),
        handsElapsed: Number(pen.hands_elapsed || 0),
        startedAtMs: Number(pen.started_at_ms || (pen.started_at ? Date.parse(pen.started_at) : 0)) || 0,
        priorPenaltyCount: Number(pen.prior_penalty_count || 0),
        reason: pen.reason || '',
      });
      if (evalState.is_active) {
        seenKeys.add(key);
        out.push({
          seatNumber: pen.seat_number ?? '?',
          playerName: pen.player_name || (pen.seat_number ? `Seat ${pen.seat_number}` : 'Player'),
          banner: evalState.sitting_out_banner,
        });
      }
    }
    return out;
  }, [fullscreenSeats, fullscreenTable?.max_seats, fullscreenTableNum, wave5ActivePenalties]);

  const wave5TagTeamMembers = useMemo(() => {
    const rosterMembers = asArray(wave5TagTeamRoster?.members);
    if (rosterMembers.length >= 2) return rosterMembers;
    const cfgMembers = asArray(
      tournamentSettings.wave5_tag_team?.members
      || tournamentSettings.tag_team?.members
      || tournamentSettings.wave5?.tag_team?.members
    );
    if (cfgMembers.length >= 2) return cfgMembers;
    return [
      { id: 'member-a', name: 'Partner A' },
      { id: 'member-b', name: 'Partner B' },
    ];
  }, [wave5TagTeamRoster, tournamentSettings.wave5_tag_team?.members, tournamentSettings.tag_team?.members, tournamentSettings.wave5?.tag_team?.members]);

  const wave5TagTeamState = useMemo(() => evaluateTagTeamRosterState({
    teamId: wave5TagTeamRoster?.team_id || `table-${fullscreenTableNum || 1}`,
    members: wave5TagTeamMembers,
    activeMemberId: wave5TagTeamMembers[wave5TagTeamIdx % wave5TagTeamMembers.length]?.id,
    swapHistory: wave5TagSwaps,
    mandatoryMinSwaps: 1,
  }), [wave5TagTeamRoster?.team_id, fullscreenTableNum, wave5TagTeamMembers, wave5TagTeamIdx, wave5TagSwaps]);

  const handleWave5FloorDispatch = useCallback(async (category, label) => {
    const tid = fullscreenTable?.tournament_id;
    const tNum = Number(fullscreenTableNum);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || wave5Busy) return;
    haptic?.();
    const ticket = buildFloorDispatchTicket({
      tableNumber: tNum,
      category,
      requestedBy: `Table ${tNum} Tablet`,
    });
    setWave5Busy(category);
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'floor_dispatch_ticket',
          table_number: tNum,
          category: ticket.category,
          ticket,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        const respData = j ? apiData(j) : {};
        const serverTicketId = respData?.ticket?.id || j?.ticket?.id || respData?.id || ticket.id;
        broadcastChange?.('tournaments');
        setToast?.({ type: 'success', text: `${label} Dispatched For Table ${tNum} (${serverTicketId})` });
      } else {
        setToast?.({ type: 'error', text: apiError(j, `${label} Dispatch Failed`) });
      }
    } catch {
      setToast?.({ type: 'error', text: `Network Error Dispatching ${label}` });
    } finally {
      setWave5Busy('');
    }
  }, [fullscreenTable?.tournament_id, fullscreenTableNum, wave5Busy, haptic, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleWave5AdvanceMixedGame = useCallback(async () => {
    const tid = fullscreenTable?.tournament_id;
    const tNum = Number(fullscreenTableNum);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || wave5Busy) return;
    haptic?.();
    const perGame = Number(wave5MixedState.units_per_game || 8);
    const nextHand = wave5MixedHand + perGame;
    setWave5Busy('advance_mixed_game');
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'advance_mixed_game',
          table_number: tNum,
          current_hand_number: nextHand,
          next_game: wave5MixedState.next_game,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        const respData = j ? apiData(j) : {};
        const serverHand = Number(
          respData?.mixed_game_rotation?.current_hand_number
          ?? respData?.wave5_telemetry?.mixed_game_rotation?.current_hand_number
          ?? nextHand
        );
        setWave5MixedHand(Number.isFinite(serverHand) && serverHand >= 1 ? serverHand : nextHand);
        broadcastChange?.('tournaments');
        setToast?.({ type: 'success', text: `Mixed Game Advanced To ${wave5MixedState.next_game}` });
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Advance Mixed Game Failed') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Advancing Mixed Game' });
    } finally {
      setWave5Busy('');
    }
  }, [fullscreenTable?.tournament_id, fullscreenTableNum, wave5Busy, haptic, wave5MixedState, wave5MixedHand, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleWave5SubmitBreakChips = useCallback(async () => {
    const tid = fullscreenTable?.tournament_id;
    const tNum = Number(fullscreenTableNum);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || wave5Busy) return;
    haptic?.();
    const submissions = fullscreenSeats
      .filter((s) => s && s.status !== 'eliminated')
      .map((s) => ({
        player_id: s.player_id || s.entry_id || s.id || null,
        player_name: String(s.player_name || `Seat ${s.seat_number || 0}`).trim(),
        table_number: tNum,
        seat_number: Math.max(0, Number(s.seat_number) || 0),
        chip_count: Math.max(0, Math.round(Number(s.current_chips ?? s.chips ?? 0) || 0)),
        dealer_verified: true,
      }));
    const reconciled = reconcileBreakChipCounts(submissions, {
      totalChipsInPlay: Number(tournamentData.total_chips_in_play || 0),
    });
    setWave5Busy('submit_break_chips');
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit_break_chips',
          table_number: tNum,
          dealer_verified: true,
          submissions,
          summary: reconciled,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        broadcastChange?.('tournaments');
        setToast?.({ type: 'success', text: `Dealer-Verified Break Chips Submitted (${reconciled.verified_count} Seats)` });
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Break Chip Count Submit Failed') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Submitting Break Chip Counts' });
    } finally {
      setWave5Busy('');
    }
  }, [fullscreenTable?.tournament_id, fullscreenTableNum, wave5Busy, haptic, fullscreenSeats, tournamentData.total_chips_in_play, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  const handleWave5TagTeamSwap = useCallback(async () => {
    const tid = fullscreenTable?.tournament_id;
    const tNum = Number(fullscreenTableNum);
    if (!tid || !Number.isInteger(tNum) || tNum <= 0 || wave5Busy) return;
    haptic?.();
    const currentMember = wave5TagTeamMembers[wave5TagTeamIdx % wave5TagTeamMembers.length];
    const nextIdx = (wave5TagTeamIdx + 1) % wave5TagTeamMembers.length;
    const nextMember = wave5TagTeamMembers[nextIdx];
    const nextSwaps = [
      ...wave5TagSwaps,
      {
        from_member_id: currentMember?.id || null,
        to_member_id: nextMember?.id || null,
        at: new Date().toISOString(),
      },
    ];
    const teamId = wave5TagTeamRoster?.team_id || `table-${tNum}`;
    const firstActiveSeat = fullscreenSeats.find((s) => s && s.status !== 'eliminated');
    const seatNum = Number(wave5TagTeamRoster?.seat_number ?? firstActiveSeat?.seat_number ?? 1) || 1;
    setWave5Busy('tag_team_swap');
    try {
      const fetchFn = commanderFetchFn || commanderFetch;
      const r = await fetchFn(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'tag_team_swap',
          table_number: tNum,
          seat_number: seatNum,
          team_id: teamId,
          members: wave5TagTeamMembers,
          active_member_id: nextMember?.id,
          swap_history: nextSwaps,
        }),
      });
      const j = parseApiResponse ? await parseApiResponse(r) : await r.json().catch(() => null);
      if (r.ok && j?.success !== false) {
        const respData = j ? apiData(j) : {};
        const serverRoster = respData?.roster || respData?.tag_team_roster || null;
        if (serverRoster?.active_member_id) {
          const foundIdx = wave5TagTeamMembers.findIndex((m) => String(m?.id) === String(serverRoster.active_member_id));
          setWave5TagTeamIdx(foundIdx >= 0 ? foundIdx : nextIdx);
        } else {
          setWave5TagTeamIdx(nextIdx);
        }
        setWave5TagSwaps(Array.isArray(serverRoster?.swap_history) ? serverRoster.swap_history : nextSwaps);
        broadcastChange?.('tournaments');
        setToast?.({ type: 'success', text: `Tag-Team Active Player Swapped To ${nextMember?.name || 'Partner'}` });
      } else {
        setToast?.({ type: 'error', text: apiError(j, 'Tag-Team Swap Failed') });
      }
    } catch {
      setToast?.({ type: 'error', text: 'Network Error Recording Tag-Team Swap' });
    } finally {
      setWave5Busy('');
    }
  }, [fullscreenTable?.tournament_id, fullscreenTableNum, wave5Busy, haptic, wave5TagTeamMembers, wave5TagTeamIdx, wave5TagSwaps, wave5TagTeamRoster, fullscreenSeats, commanderFetchFn, parseApiResponse, broadcastChange, setToast]);

  if (!fullscreenTable) return null;

  const n = fullscreenTable.table_number || fullscreenTable.number;
  const isA = Boolean(callFloorId);
  const pickedUp = ['acknowledged', 'en_route'].includes(callFloorStatus);
  const toolScope = JSON.stringify([venueId, n, fullscreenTable.tournament_id, lockedTable]);
  const tournamentCurrency = fullscreenTable._tournamentData?.settings?.currency || 'USD';
  const defaultBountyAmt = Number(fullscreenTable._tournamentData?.bounty_amount || 0);
  const isBountyMode = defaultBountyAmt > 0
    || ['bounty', 'pko', 'progressive_knockout'].includes(String(fullscreenTable._tournamentData?.tournament_type || '').toLowerCase());
  const isH4hActive = Boolean(
    isTournamentTable(fullscreenTable)
    && fullscreenTable.tournament_id
    && (tournamentStatus === 'hand_for_hand' || tournamentData.hand_for_hand || tournamentData.alerts?.hand_for_hand)
  );
  const isBreakOrPaused = Boolean(
    isTournamentTable(fullscreenTable)
    && fullscreenTable.tournament_id
    && (
      ['break', 'paused'].includes(tournamentStatus)
      || tournamentData.alerts?.on_break
      || tournamentData.on_break
      || tournamentData.clock?.clock_state?.status === 'paused'
    )
  );
  const allBreakReady = Boolean(breakReady.dealer_seated && breakReady.color_up_verified && breakReady.bags_unbagged);

  return (
    <div data-dark-surface="true" onClickCapture={tabletControlFeedback} className="tt-fullscreen tt-premium" data-tablet-theme={tabletTheme(theme)} style={{ position: 'fixed', inset: 0, zIndex: 9999, background: '#1a1f22', display: 'flex', flexDirection: 'column', animation: 'fullscreenIn 0.2s ease-out', overscrollBehavior: 'none', touchAction: 'manipulation', overflow: 'hidden', height: '100dvh', width: '100vw' }}>
      <header className="tt-header">
        <div className="tt-header-identity"><strong>Table {String(n).padStart(2, '0')}</strong>{tabletTheme(theme) !== 'arctic-steel' && <span className="tt-header-venue">{venueName}</span>}</div>
        <span className="tt-header-game">{tabletTheme(theme) === 'arctic-steel' && <span className="tt-header-venue">{venueName}</span>}{isTournamentTable(fullscreenTable) ? ((fullscreenTable._tournamentData || fullscreenTable.tournament)?.name || tabletTournamentTitle(fullscreenTable._tournamentData || fullscreenTable.tournament)) : fullscreenTable.stakes || 'Cash Game'}<small>{[headerGameName, isTournamentTable(fullscreenTable) ? 'Tournament' : 'Cash Game'].filter(Boolean).join(' · ')}</small></span>
        <div className="tt-header-status">
          <span className="tt-occupancy">{fullscreenSeats.length} / {fullscreenTable.max_seats || 9} Seated</span>
          <SatinButton size="sm" variant="secondary" className="tt-tournament-tools-toggle"
            aria-label={isTournamentTable(fullscreenTable) ? 'Tournament Tools' : 'Table Tools'}
            title={isTournamentTable(fullscreenTable) ? 'Tournament Tools' : 'Table Tools'} aria-expanded={tournamentToolsOpen}
            aria-controls="tt-tournament-tools" onClick={() => { haptic(); setTournamentToolsOpen(v => !v); }}>
            <Radio size={17} aria-hidden="true" />
          </SatinButton>
          {!lockedTable && (
            <div className="tt-manager-actions">
              {!isFullscreen && (
                <SatinButton
                  variant="secondary"
                  size="md"
                  onClick={() => { haptic('light'); requestTabletFullscreen().catch(() => {}); }}
                  aria-label="Enter Full Screen" title="Enter Full Screen"
                  data-testid="tablet-enter-fullscreen-btn"
                  style={{ minHeight: 44 }}
                >
                  <Maximize2 size={15} color="#F2F7FF" aria-hidden="true" /><span>Full Screen</span>
                </SatinButton>
              )}
              <SatinButton
                variant="primary"
                size="md"
                onClick={() => { haptic(); requestTabletFullscreen().catch(() => {}); lockToTable(n); }}
                aria-label="Lock Table Kiosk"
                title="Lock Tablet To This Table (Manager PIN Required To Unlock)"
                style={{ minHeight: 44 }}
              >
                <Lock size={16} color="#F2F7FF" aria-hidden="true" /><span>Lock Table</span>
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="md"
                onClick={() => { haptic('light'); exitTabletFullscreen().catch(() => {}); setFullscreenTable(null); }}
                aria-label="Close Fullscreen" title="Close Fullscreen"
                style={{ minHeight: 44, minWidth: 44, borderRadius: '50%', padding: 0 }}
              >
                <X size={20} color="#fff" aria-hidden="true" />
              </SatinButton>
            </div>
          )}

          {lockedTable && (
            <div className="tt-kiosk-unlock">
              <SatinButton
                variant="secondary"
                size="md"
                onClick={() => { haptic(); setShowPinModal(true); setPinValue(''); setPinError(''); }}
                title="Unlock - Requires Manager PIN"
                style={{ minHeight: 44 }}
              >
                <Lock size={14} aria-hidden="true" /> Unlock
              </SatinButton>
            </div>
          )}
        </div>
      </header>
      {tournamentToolsOpen && (
        <section id="tt-tournament-tools" className="tt-tournament-tools" aria-label={isTournamentTable(fullscreenTable) ? 'Tournament Tools' : 'Table Tools'}
          onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setTournamentToolsOpen(false); } }}>
          <div className="tt-tournament-tools-heading"><strong>{isTournamentTable(fullscreenTable) ? 'Tournament Tools' : 'Table Tools'}</strong>
            <SatinButton size="sm" variant="secondary" aria-label={isTournamentTable(fullscreenTable) ? 'Close Tournament Tools' : 'Close Table Tools'} onClick={() => setTournamentToolsOpen(false)}><X size={18} aria-hidden="true" /></SatinButton>
          </div>
          <TabletFeedbackControls />
          {lockedTable && !isFullscreen && (
            <SatinButton
              variant="secondary"
              size="md"
              onClick={() => { haptic('light'); requestTabletFullscreen().catch(() => {}); setTournamentToolsOpen(false); }}
              aria-label="Enter Full Screen"
              data-testid="locked-enter-fullscreen-btn"
              style={{ minHeight: 44 }}
            >
              <Maximize2 size={14} aria-hidden="true" /> Full Screen
            </SatinButton>
          )}
          {isTournamentTable(fullscreenTable) && fullscreenTable.tournament_id && <>
            <SatinButton variant={momentStripOpen ? 'primary' : 'secondary'} size="md" pressed={momentStripOpen}
              data-testid="fullscreen-tag-moment-toggle" onClick={() => { haptic(); setTournamentToolsOpen(false); setMomentStripOpen(v => !v); }}>
              <Radio size={18} aria-hidden="true" /> Tag Moment
            </SatinButton>
            <SatinButton variant="secondary" size="md" data-testid="fullscreen-bag-photo-btn" onClick={() => {
              haptic();
              const firstEntry = fullscreenSeats.find((seat) => seat && (seat.entry_id || seat.id));
              setBagProofEntryId(firstEntry ? String(firstEntry.entry_id || firstEntry.id) : '');
              setBagProofChips(firstEntry?.current_chips ? String(firstEntry.current_chips) : '');
              setTournamentToolsOpen(false);
              setBagProofOpen(true);
            }}>
              <Camera size={18} aria-hidden="true" /> Bag Photo Proof
            </SatinButton>
            <div
              data-testid="fullscreen-wave5-action-bar"
              className="tt-floor-tools"
            >
              <SatinButton
                variant={wave5BarOpen ? 'primary' : 'secondary'}
                size="sm"
                data-testid="fullscreen-w5-toggle"
                aria-expanded={wave5BarOpen}
                onClick={() => setWave5BarOpen((v) => !v)}
                style={{ minHeight: 44, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
              >
                <Bell size={13} aria-hidden="true" /> {wave5BarOpen ? 'Hide Floor Tools' : 'Floor Tools'}
              </SatinButton>
              {wave5BarOpen && (
                <>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={Boolean(wave5Busy)}
                    data-testid="fullscreen-w5-call-floor"
                    data-tablet-action="floor"
                    onClick={() => handleWave5FloorDispatch('floor_call', 'Floor Call')}
                    style={{ minHeight: 44, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                  >
                    <TabletActionIcon action="floor" state={wave5Busy === 'floor_call' ? 'busy' : 'idle'} /> Call Floor
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={Boolean(wave5Busy)}
                    data-testid="fullscreen-w5-chip-fill"
                    data-tablet-action="chips"
                    onClick={() => handleWave5FloorDispatch('chip_fill', 'Chip Fill')}
                    style={{ minHeight: 44, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                  >
                    <TabletActionIcon action="chips" state={wave5Busy === 'chip_fill' ? 'busy' : 'idle'} /> Chip Fill
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={Boolean(wave5Busy)}
                    data-testid="fullscreen-w5-color-up-runner"
                    onClick={() => handleWave5FloorDispatch('color_up_runner', 'Color-Up Runner')}
                    style={{ minHeight: 44, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                  >
                    <RefreshCw size={13} aria-hidden="true" /> Color-Up Runner
                  </SatinButton>
                  <span
                    data-testid="fullscreen-w5-mixed-game-pill"
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      padding: '4px 10px', borderRadius: 999,
                      background: '#0D192E', border: '1px solid #1054AE',
                      color: '#F2F7FF', fontSize: 11, fontWeight: 800,
                    }}
                  >
                    {wave5MixedState.active_game} · Next: {wave5MixedState.next_game}
                  </span>
                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={Boolean(wave5Busy)}
                    data-testid="fullscreen-w5-advance-mixed"
                    onClick={handleWave5AdvanceMixedGame}
                    style={{ minHeight: 44, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                  >
                    Advance Game
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={Boolean(wave5Busy)}
                    data-testid="fullscreen-w5-break-chips"
                    data-tablet-action="update-stacks"
                    onClick={handleWave5SubmitBreakChips}
                    style={{ minHeight: 44, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                  >
                    <TabletActionIcon action="update-stacks" state={wave5Busy === 'submit_break_chips' ? 'busy' : 'idle'} /> Break Chip Count
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    data-testid="fullscreen-w5-tag-team-swap"
                    onClick={handleWave5TagTeamSwap}
                    style={{ minHeight: 44, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
                  >
                    <Users size={13} aria-hidden="true" /> Tag-Team: {wave5TagTeamState.active_player_name}
                  </SatinButton>
                  {wave5PenalizedSeats.map((p) => (
                    <span
                      key={`pen-${p.seatNumber}`}
                      data-testid={`fullscreen-w5-penalty-seat-${p.seatNumber}`}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 4,
                        padding: '4px 8px', borderRadius: 999,
                        background: '#0D192E', border: '1px solid #EF4444',
                        color: '#FCA5A5', fontSize: 10, fontWeight: 800,
                      }}
                    >
                      S{p.seatNumber}: {p.banner}
                    </span>
                  ))}
                </>
              )}
            </div>
          </>}
        </section>
      )}
      {isNextToBreak && (
        <div
          data-testid="fullscreen-next-to-break-badge"
          style={{
            position: 'absolute', top: 52, left: 12, zIndex: 70,
            display: 'inline-flex', alignItems: 'center', gap: 6,
            padding: '6px 12px', borderRadius: 999,
            background: 'rgba(239, 68, 68, 0.22)', border: '1.5px solid #EF4444',
            color: '#F2F7FF', fontSize: 12, fontWeight: 800, letterSpacing: '0.04em',
            textTransform: 'uppercase',
          }}
        >
          <AlertTriangle size={14} color="#EF4444" aria-hidden="true" />
          Next To Break
        </div>
      )}
      {isH4hActive && (
        <div
          data-testid="fullscreen-h4h-bar"
          style={{
            position: 'absolute', top: 54, left: '50%', transform: 'translateX(-50%)', zIndex: 72,
            display: 'flex', alignItems: 'center', gap: 10,
            padding: '6px 12px', borderRadius: 12,
            background: '#0A1829', border: '1.5px solid #1054AE',
            boxShadow: '0 6px 20px rgba(0,0,0,0.45)',
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 800, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Hand-For-Hand
          </span>
          <SatinButton
            variant={h4hComplete ? 'primary' : 'danger'}
            size="sm"
            disabled={h4hBusy}
            data-testid="fullscreen-h4h-complete-btn"
            onClick={handleToggleFullscreenH4h}
            style={{ minHeight: 40, padding: '6px 14px', fontSize: 12, fontWeight: 800 }}
          >
            {h4hComplete ? <CheckCircle size={15} aria-hidden="true" /> : <Hand size={15} aria-hidden="true" />}
            {h4hBusy ? 'Syncing...' : h4hComplete ? 'Hand Complete (Tap To Undo)' : 'Hand Complete'}
          </SatinButton>
        </div>
      )}
      {isBreakOrPaused && (
        <div
          data-testid="fullscreen-break-readiness-strip"
          style={{
            position: 'absolute', bottom: 72, left: '50%', transform: 'translateX(-50%)', zIndex: 72,
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'center',
            padding: '8px 12px', borderRadius: 12,
            background: '#0D192E', border: `1.5px solid ${allBreakReady ? '#1054AE' : '#445E77'}`,
            boxShadow: '0 6px 24px rgba(0,0,0,0.5)',
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 800, color: allBreakReady ? '#F2F7FF' : '#A9BDD1', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {allBreakReady ? 'Break Ready' : 'Break Check-In'}
          </span>
          {[
            { key: 'dealer_seated', label: 'Dealer Seated' },
            { key: 'color_up_verified', label: 'Color-Up Verified' },
            { key: 'bags_unbagged', label: 'Bags Unbagged' },
          ].map((item) => {
            const active = Boolean(breakReady[item.key]);
            return (
              <SatinButton
                key={item.key}
                variant={active ? 'primary' : 'secondary'}
                size="sm"
                pressed={active}
                disabled={breakReadyBusy}
                onClick={() => handleToggleFullscreenBreakReady(item.key)}
                style={{ minHeight: 38, padding: '4px 10px', fontSize: 11, fontWeight: 800 }}
              >
                {active && <CheckCircle size={13} aria-hidden="true" />}
                {item.label}
              </SatinButton>
            );
          })}
        </div>
      )}
      {!isTournamentTable(fullscreenTable) && <CashAlerts players={fullscreenSeats} adjustTime={adjustTime} />}
      <div className="tt-workspace">
        <div className="tt-viewport" style={roomStyle}>
          {renderTableVisual(fullscreenTable, true)}
        </div>

        {/* Dealer Quick-Action Tray */}
        <div className="tt-tray">
          <div>
            <SatinButton data-tablet-action="floor"
              variant={isA ? 'danger' : 'primary'}
              size="md"
              disabled={callFloorSending || pickedUp}
              style={{ minHeight: 46 }}
              onClick={!isA ? async () => {
                haptic('heavy');
                setCallFloorSending(true);
                try {
                  const r = await commanderFetchFn('/api/commander/floor-call', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ venue_id: venueId, table_number: n, table_name: fullscreenTable.table_name || `Table ${n}` }),
                  });
                  const j = await parseApiResponse(r);
                  if (j.success && prevTableNumRef.current !== n) {
                    broadcastChange('floor_calls');
                  } else if (j.success) {
                    setCallFloorStatus(apiData(j).status || 'pending');
                    setCallFloorId(apiData(j).id || null);
                    setToast({ type: 'success', text: `Floor Called - Table ${n}` });
                    broadcastChange('floor_calls');
                  } else {
                    setToast({ type: 'error', text: apiError(j, 'Floor Call Failed') });
                  }
                } catch {
                  setToast({ type: 'error', text: 'Network Error' });
                }
                setCallFloorSending(false);
              } : async () => {
                haptic();
                try {
                  const r = await commanderFetchFn('/api/commander/floor-call', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'cancel', call_id: callFloorId, venue_id: venueId }),
                  });
                  const j = await parseApiResponse(r);
                  if (j.success && prevTableNumRef.current !== n) {
                    broadcastChange('floor_calls');
                  } else if (j.success) {
                    setToast({ type: 'success', text: 'Floor Call Cancelled' });
                    broadcastChange('floor_calls');
                    setCallFloorStatus(null);
                    setCallFloorId(null);
                  } else {
                    setToast({ type: 'error', text: apiError(j, 'Cancel Failed') });
                  }
                } catch {
                  setToast({ type: 'error', text: 'Network Error' });
                }
              }}
            >
              <TabletActionIcon action="floor" state={callFloorSending ? 'busy' : pickedUp ? callFloorStatus : isA ? 'pending' : 'idle'} />
              {pickedUp ? (callFloorStatus === 'en_route' ? 'Floor En Route' : 'Floor Claimed') : isA ? 'Cancel Floor' : 'Call Floor'}
            </SatinButton>

            <SatinButton data-tablet-action="chips" variant="secondary" size="md" style={{ minHeight: 46 }} disabled={trayBusy !== ''} onClick={() => { haptic(); sendTrayFloorCall(n, 'chip_fill', 'Chip Runner'); }}>
              <TabletActionIcon action="chips" state={trayBusy === 'chip_fill' ? 'busy' : 'idle'} /> Chip Runner
            </SatinButton>

            <SatinButton data-tablet-action="food" variant="secondary" size="md" style={{ minHeight: 46 }} disabled={trayBusy !== ''} onClick={() => { haptic(); sendTrayFoodRequest(n); }}>
              <TabletActionIcon action="food" state={trayBusy === 'food' ? 'busy' : 'idle'} /> Food / Drink
            </SatinButton>

            <SatinButton data-tablet-action="high-hand" variant="secondary" size="md" style={{ minHeight: 46 }} onClick={() => { haptic(); setHhPlayerName(''); setHhDescription(''); setHighHandModal(true); }}>
              <TabletActionIcon action="high-hand" state={hhBusy ? 'busy' : highHandModal ? 'active' : 'idle'} /> High Hand
            </SatinButton>

            {!isTournamentTable(fullscreenTable) && fullscreenSeats.some((player) => player.has_time_clock === true) && (
              <SatinButton data-tablet-action="time-collect" variant="secondary" size="md" style={{ minHeight: 46 }} disabled={trayBusy !== ''} onClick={() => { haptic(); sendTrayFloorCall(n, 'time_collection', 'Time Collection'); }}>
                <TabletActionIcon action="time-collect" state={trayBusy === 'time_collection' ? 'busy' : 'idle'} /> Time Collect
              </SatinButton>
            )}

          </div>

          <div>
            {isTournamentTable(fullscreenTable) && fullscreenTable.tournament_id && !showTournamentClock && (
              <SatinButton data-tablet-action="tournament-clock"
                variant="secondary"
                size="md"
                style={{ minHeight: 46 }}
                onClick={() => {
                  haptic();
                  const t = fullscreenTable.tournament_id;
                  const U = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                  if (!t || !U.test(t)) return;
                  setLockedTournamentId(t);
                  setShowTournamentClock(true);
                }}
              >
                <TabletActionIcon action="tournament-clock" state={tournamentClockPaused ? 'paused' : tournamentStatus === 'running' ? 'running' : 'idle'} /> Tournament Clock
              </SatinButton>
            )}

            {/* Shot Clock Button (Table-Tablet Live Action Clock via normalizeShotClockConfig + TD fleet_shot_clock_active) */}
        {isTournamentTable(fullscreenTable) && effectiveShotClockEnabled && (() => {
          const scDuration = shotClockCfg.seconds || 30;
          const scActive = shotClockSeconds !== null;
          return (
            <SatinButton data-tablet-action="shot-clock"
              variant={scActive ? 'danger' : 'secondary'}
              size="md"
              onClick={() => {
                haptic();
                if (shotClockSeconds === null) shotClock.start(scDuration);
                setShotClockCollapsed(false);
              }}
              style={{
                minHeight: 46,
              }}
            >
              <TabletActionIcon action="shot-clock" state={shotClock.phase} seconds={shotClockSeconds} duration={shotClock.totalSeconds || scDuration} />
              <span style={{ fontSize: 14, fontWeight: 800 }}>
                {scActive ? `${shotClockSeconds}s` : `${scDuration}s Shot Clock`}
              </span>
              {fleetShotClockActive && (
                <span style={{ fontSize: 10, fontWeight: 800, padding: '2px 6px', borderRadius: 999, background: 'rgba(16, 84, 174, 0.28)', border: '1px solid #1054AE', color: '#F2F7FF' }}>
                  Fleet Live
                </span>
              )}
            </SatinButton>
          );
        })()}

            <CallClock key={toolScope} players={fullscreenSeats} tableNumber={n} />
            {!lockedTable && isTournamentTable(fullscreenTable) && (
              <StackButton key={'counts' + toolScope} tournamentId={fullscreenTable.tournament_id} tableNumber={n}
                players={fullscreenSeats} stats={fullscreenTable._tournamentStats}
                fetchFn={commanderFetchFn} onSaved={onStacksSaved} />
            )}
          </div>
        </div>

      </div>

      {/* Tournament Clock Overlay */}
      {showTournamentClock
        && lockedTournamentId
        && fullscreenTable?.tournament_id
        && fullscreenTable.tournament_id === lockedTournamentId
        && isTournamentTable(fullscreenTable) && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 10001, background: '#0D192E', display: 'flex', flexDirection: 'column' }}>
            <SatinButton
              variant="secondary"
              size="md"
              onClick={() => { haptic(); setShowTournamentClock(false); setLockedTournamentId(null); }}
              style={{ flex: 'none', alignSelf: 'flex-start', margin: '4px 10px', minHeight: 44 }}
            >
              <ArrowLeft size={18} color="#F2F7FF" aria-hidden="true" /> Back To Table
            </SatinButton>
            <iframe
              src={'/commander/tournaments/' + lockedTournamentId + '/clock-display?view=dealer&muted=1'}
              style={{ flex: 1, minHeight: 0, width: '100%', border: 'none', display: 'block' }}
              allow="autoplay; fullscreen 'none'"
              title="Tournament Clock"
            />
          </div>
        )}

      {/* Shot Clock Overlay (Table-Tablet Only, With Per-Seat Time-Bank Chips & PKO Bounty Values) */}
      {effectiveShotClockEnabled && shotClockSeconds !== null && (() => {
        const secs = shotClockSeconds;
        const scDuration = shotClockCfg.seconds || 30;
        const tbSeconds = shotClockCfg.time_bank_seconds || 30;
        const isUrgent = shotClock.phase !== 'paused' && secs <= 10;
        const isExpired = secs <= 0;
        const maxSeatsCount = Number(fullscreenTable?.max_seats || fullscreenTable?._tournamentData?.settings?.table_max || 9);
        const seatEntries = fullscreenSeats.length > 0
          ? fullscreenSeats
            .filter((s) => s && Number(s.seat_number) > 0 && s.status !== 'eliminated')
            .sort((a, b) => Number(a.seat_number) - Number(b.seat_number))
          : Array.from({ length: maxSeatsCount }, (_, idx) => ({ seat_number: idx + 1, player_name: `Seat ${idx + 1}` }));

        if (shotClockCollapsed) {
          return (
            <div
              onClick={() => { haptic('light'); setShotClockCollapsed(false); }}
              style={{
                position: 'fixed', top: 6, left: '50%', transform: 'translateX(-50%)',
                zIndex: 9999, width: 88, height: 50,
                background: isUrgent ? 'rgba(239,68,68,0.95)' : 'rgba(10,24,41,0.94)',
                borderRadius: 14, display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: 'pointer', border: `2px solid ${isUrgent ? '#EF4444' : '#1054AE'}`,
                boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
                animation: isUrgent && secs > 0 ? 'tt-clock-warning 1s ease-in-out infinite' : 'none',
              }}
            >
              <span style={{ fontSize: 26, fontWeight: 900, color: '#FFFFFF', fontVariantNumeric: 'tabular-nums' }}>{secs}</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#A9BDD1', marginLeft: 2 }}>s</span>
            </div>
          );
        }

        return (
          <div data-scrollable="true" style={{
            position: 'absolute', inset: 0, zIndex: 9999,
            background: 'rgba(4,13,24,0.97)',
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            padding: 16, overflowY: 'auto', transition: 'background 0.5s',
          }}>
            <div style={{ fontSize: 18, fontWeight: 800, color: '#FFFFFF', letterSpacing: 3, textTransform: 'uppercase', marginBottom: 14, opacity: 0.92 }}>
              {isExpired ? "TIME'S UP" : `TABLE ${n} SHOT CLOCK`}
            </div>
            {tournamentClockPaused && shotClockCouplePause && (
              <div
                role="status"
                data-testid="shot-clock-tournament-paused-badge"
                style={{
                  marginBottom: 12,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 14px',
                  borderRadius: 999,
                  background: 'rgba(239, 68, 68, 0.22)',
                  border: '1.5px solid #EF4444',
                  color: '#F2F7FF',
                  fontSize: 12,
                  fontWeight: 800,
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                }}
              >
                <AlertTriangle size={14} color="#FCA5A5" aria-hidden="true" />
                Tournament Clock Paused
              </div>
            )}
            <TabletClockDial seconds={secs} duration={shotClock.totalSeconds} paused={shotClock.phase === 'paused'} label="Shot Clock" />
            <div style={{ marginTop: 18, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
              {secs > 0 && <SatinButton variant="secondary" size="md" onClick={shotClock.phase === 'paused' ? shotClock.resume : shotClock.pause}>{shotClock.phase === 'paused' ? 'Resume' : 'Pause'}</SatinButton>}
              <SatinButton variant="secondary" size="md" style={{ minHeight: 44 }} onClick={(e) => { e.stopPropagation(); haptic('light'); setShotClockCollapsed(true); }}>
                Minimize
              </SatinButton>
              <SatinButton
                variant="primary"
                size="md"
                style={{ minHeight: 44 }}
                onClick={(e) => {
                  e.stopPropagation(); haptic();
                  shotClock.start(scDuration);
                }}
              >
                Next Player ({scDuration}s)
              </SatinButton>
              <SatinButton
                variant="danger"
                size="md"
                style={{ minHeight: 44 }}
                onClick={(e) => {
                  e.stopPropagation(); haptic('light');
                  shotClock.clear(); setShotClockCollapsed(false);
                }}
              >
                Stop
              </SatinButton>
            </div>

            {/* Per-Seat Time-Bank Chips (+30s) & Live PKO Bounty Values */}
            {baseTimeBankChips > 0 && (
              <div
                onClick={(e) => e.stopPropagation()}
                style={{
                  marginTop: 18, width: '100%', maxWidth: 680,
                  background: '#0D192E', border: '1px solid #445E77', borderRadius: 14, padding: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, fontWeight: 800, color: '#F2F7FF', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                    Per-Seat Time Bank (+{tbSeconds}s Per Chip){globalTimeBankBonus > 0 ? ` · +${globalTimeBankBonus} TD Refill` : ''}
                  </span>
                  <span style={{ fontSize: 11, color: '#A9BDD1', fontWeight: 600 }}>
                    Tap A Seat To Spend 1 Time-Bank Chip
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(126px, 1fr))', gap: 8 }}>
                  {seatEntries.map((entry) => {
                    const seatNum = Number(entry.seat_number);
                    const remaining = getSeatTimeBanksLeft(seatNum);
                    const liveBounty = Number(entry.bounty_value || 0) || (isBountyMode ? defaultBountyAmt : 0);
                    const isActiveSeat = selectedTimeBankSeat === seatNum;
                    return (
                      <SatinButton
                        key={seatNum}
                        variant={isActiveSeat ? 'primary' : 'secondary'}
                        size="sm"
                        disabled={remaining <= 0}
                        onClick={() => spendSeatTimeBank(seatNum)}
                        style={{
                          minHeight: 54,
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'flex-start',
                          justifyContent: 'center',
                          padding: '6px 10px',
                          gap: 2,
                          opacity: remaining <= 0 ? 0.45 : 1,
                        }}
                      >
                        <div style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                          <span style={{ fontSize: 12, fontWeight: 800, color: '#FFFFFF' }}>S{seatNum}</span>
                          <span style={{ fontSize: 11, fontWeight: 800, color: remaining > 0 ? '#F2F7FF' : '#EF4444' }}>
                            +{tbSeconds}s ({remaining}×)
                          </span>
                        </div>
                        <span style={{ fontSize: 11, color: '#A9BDD1', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {entry.player_name || `Seat ${seatNum}`}
                        </span>
                        {liveBounty > 0 && (
                          <span style={{ fontSize: 10, fontWeight: 700, color: '#F2F7FF' }}>
                            Bounty {formatTournamentCurrency(liveBounty, tournamentCurrency)}
                          </span>
                        )}
                      </SatinButton>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {toast && (
        <div style={{
          position: 'absolute', top: 80, left: '50%', transform: 'translateX(-50%)', zIndex: 10001,
          padding: '12px 20px', borderRadius: 14, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
          background: toast.type === 'success' ? 'rgba(16, 84, 174,0.95)' : 'rgba(239,68,68,0.95)',
          color: '#fff', fontSize: 15, fontWeight: 700, boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
        }}>
          <span>{toast.text}</span>
          {toast.moveSlip && typeof onPrintMoveSlip === 'function' && (
            <SatinButton
              variant="secondary"
              size="sm"
              data-testid="fullscreen-print-move-slip-btn"
              onClick={() => { haptic(); onPrintMoveSlip(toast.moveSlip); }}
              style={{ minHeight: 36 }}
            >
              <Printer size={14} aria-hidden="true" /> Print Move Slip
            </SatinButton>
          )}
        </div>
      )}

      {isTournamentTable(fullscreenTable) && fullscreenTable.tournament_id && momentStripOpen && (
        <div
          data-testid="fullscreen-feature-moment-strip"
          style={{
            position: 'absolute', bottom: isBreakOrPaused ? 132 : 72, left: '50%', transform: 'translateX(-50%)', zIndex: 74,
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'center',
            padding: '8px 12px', borderRadius: 12,
            background: '#0D192E', border: '1.5px solid #1054AE',
            boxShadow: '0 6px 24px rgba(0,0,0,0.55)',
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 800, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Feature Moment
          </span>
          <select
            aria-label="Feature Moment Seat"
            value={momentSeatNum}
            onChange={(e) => setMomentSeatNum(e.target.value)}
            style={{
              minHeight: 38, padding: '4px 8px', borderRadius: 8,
              border: '1px solid #445E77', background: '#0A1829', color: '#F2F7FF', fontSize: 12, fontWeight: 700,
            }}
          >
            <option value="">Table {n}</option>
            {fullscreenSeats
              .filter((s) => s && Number(s.seat_number) > 0)
              .map((s) => (
                <option key={s.seat_number} value={String(s.seat_number)}>
                  S{s.seat_number} · {s.player_name || `Seat ${s.seat_number}`}
                </option>
              ))}
          </select>
          {[
            { key: 'all_in', label: 'All-In' },
            { key: 'double_up', label: 'Double-Up' },
            { key: 'knockout', label: 'Knockout' },
            { key: 'mystery_pull', label: 'Mystery Pull' },
          ].map((m) => (
            <SatinButton
              key={m.key}
              variant="primary"
              size="sm"
              disabled={Boolean(momentBusyKey)}
              data-testid={`fullscreen-moment-${m.key}`}
              onClick={() => handleTagFullscreenFeatureMoment(m.key, m.label)}
              style={{ minHeight: 38, padding: '4px 12px', fontSize: 12, fontWeight: 800 }}
            >
              {momentBusyKey === m.key ? 'Tagging...' : m.label}
            </SatinButton>
          ))}
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => setMomentStripOpen(false)}
            style={{ minHeight: 38, padding: '4px 8px' }}
          >
            <X size={14} aria-hidden="true" />
          </SatinButton>
        </div>
      )}

      {bagProofOpen && (
        <SatinDialog
          id="fullscreen-bag-photo-proof"
          open={bagProofOpen}
          onDismiss={() => !bagProofBusy && setBagProofOpen(false)}
          label="Bag-And-Tag Photo Proof And Dual-PIN Sign-Off"
          style={{ maxWidth: 480, width: '100%', padding: 20, background: '#0A1829', border: '1px solid #445E77', borderRadius: 16 }}
        >
          <form onSubmit={handleSubmitFullscreenBagProof} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#F2F7FF' }}>
                Bag Photo Proof &amp; Dual-PIN · Table {n}
              </h3>
              <SatinButton
                variant="ghost"
                size="sm"
                type="button"
                aria-label="Close Bag Photo Proof"
                onClick={() => setBagProofOpen(false)}
                style={{ minHeight: 38, minWidth: 38 }}
              >
                <X size={16} aria-hidden="true" />
              </SatinButton>
            </div>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
              Seated Player
              <select
                value={bagProofEntryId}
                onChange={(e) => {
                  const val = e.target.value;
                  setBagProofEntryId(val);
                  const found = fullscreenSeats.find((s) => String(s?.entry_id || s?.id) === val);
                  if (found?.current_chips) setBagProofChips(String(found.current_chips));
                }}
                style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 40, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
              >
                <option value="">All Active Table Seats</option>
                {fullscreenSeats
                  .filter((s) => s && (s.entry_id || s.id))
                  .map((s) => (
                    <option key={s.entry_id || s.id} value={String(s.entry_id || s.id)}>
                      S{s.seat_number} · {s.player_name || 'Player'} ({Number(s.current_chips || 0).toLocaleString()})
                    </option>
                  ))}
              </select>
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
                Bag Seal #
                <input
                  type="text"
                  value={bagProofSeal}
                  onChange={(e) => setBagProofSeal(e.target.value)}
                  placeholder="SEAL-104"
                  style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 40, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
                />
              </label>
              <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
                Verified Chips
                <input
                  type="number"
                  value={bagProofChips}
                  onChange={(e) => setBagProofChips(e.target.value)}
                  placeholder="145000"
                  style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 40, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
                />
              </label>
            </div>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
              Bag Photo Reference (Capture Or Enter Seal Photo Ref)
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleFullscreenBagPhotoAttach}
                style={{ display: 'block', width: '100%', marginTop: 4, fontSize: 12, color: '#A9BDD1' }}
              />
              <input
                type="text"
                value={bagProofPhotoRef}
                onChange={(e) => setBagProofPhotoRef(e.target.value)}
                placeholder="BAGPHOTO-T01-SEAL"
                style={{ display: 'block', width: '100%', marginTop: 6, minHeight: 38, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
              />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
                Dealer Badge / PIN
                <input
                  type="text"
                  value={bagProofDealerBadge}
                  onChange={(e) => setBagProofDealerBadge(e.target.value)}
                  placeholder="DLR-204"
                  style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 40, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
                />
              </label>
              <label style={{ fontSize: 12, fontWeight: 700, color: '#A9BDD1' }}>
                Player 4-Digit PIN
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={bagProofPlayerPin}
                  onChange={(e) => setBagProofPlayerPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="4 Digits"
                  style={{ display: 'block', width: '100%', marginTop: 4, minHeight: 40, borderRadius: 8, border: '1px solid #445E77', background: '#0D192E', color: '#F2F7FF', padding: '6px 10px' }}
                />
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <SatinButton
                variant="secondary"
                size="md"
                type="button"
                disabled={bagProofBusy}
                onClick={() => setBagProofOpen(false)}
                style={{ flex: 1, minHeight: 44 }}
              >
                Cancel
              </SatinButton>
              <SatinButton
                variant="primary"
                size="md"
                type="submit"
                disabled={bagProofBusy}
                style={{ flex: 1, minHeight: 44 }}
              >
                {bagProofBusy ? 'Submitting...' : 'Confirm Bag & Sign-Off'}
              </SatinButton>
            </div>
          </form>
        </SatinDialog>
      )}

      {movingPlayer && (
        <div style={{
          position: 'absolute', top: 80, left: '50%', transform: 'translateX(-50%)', zIndex: 10001,
          padding: '10px 20px', borderRadius: 14, display: 'flex', alignItems: 'center', gap: 12,
          background: 'rgba(16, 84, 174,0.95)', color: '#fff', fontSize: 14, fontWeight: 700,
          boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
        }}>
          Moving {movingPlayer.player_name} - Tap An Empty Seat
          <SatinButton
            variant="ghost"
            size="sm"
            style={{ minHeight: 44 }}
            onClick={() => { haptic(); setMovingPlayer(null); setToast({ type: 'success', text: 'Move Cancelled' }); }}
          >
            Cancel
          </SatinButton>
        </div>
      )}
    </div>
  );
}

/**
 * Default export: Tablet Fleet Assignment Body & Secondary Modals.
 * Rendered inside the collapsible Tablet Assignment card on /commander/table-tablets.
 */
export default function TabletFleetPanels({
  tables,
  venueId,
  displayStatus,
  registryError,
  focusTableId,
  copiedTable,
  canUnpair,
  canManageFleet,
  pingTimestamps,
  pingingTable,
  activeDirectives = [],
  claimingTable = null,
  onClaimTable = null,
  onOpenQrScanner = null,
  onCopyUrl,
  onRefreshStatus,
  onRevokeDevice,
  onRevokeTable,
  onUnpairAll,
  onPingTablet,
  onReassignTablet,
  onOpenDirective,
  setToast,
}) {
  const [qrWizardTable, setQrWizardTable] = useState(null);
  const [revokeTarget, setRevokeTarget] = useState(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [reassignTarget, setReassignTarget] = useState(null);
  const [reassignBusy, setReassignBusy] = useState(false);
  const [reassignResult, setReassignResult] = useState(null);
  const closeQrWizard = useCallback(() => setQrWizardTable(null), []);
  const closeRevokeModal = useCallback(() => setRevokeTarget(null), []);
  const closeReassignModal = useCallback(() => {
    setReassignTarget(null);
    setReassignResult(null);
  }, []);

  const fleetCounts = useMemo(() => {
    const allDevices = displayStatus ? Object.values(displayStatus).flat() : [];
    const online = allDevices.filter((d) => d.is_online).length;
    const offline = allDevices.length - online;
    const lowBattery = allDevices.filter((d) => extractDeviceTelemetry(d).lowBattery).length;
    const syncDegraded = allDevices.filter((d) => {
      const tel = extractDeviceTelemetry(d);
      return d.is_online && tel.syncDegraded;
    }).length;
    return { total: allDevices.length, online, offline, lowBattery, syncDegraded };
  }, [displayStatus]);

  const executeRevoke = async () => {
    if (!revokeTarget || revokeBusy) return;
    setRevokeBusy(true);
    try {
      if (revokeTarget.scope === 'all') {
        await onUnpairAll?.();
      } else if (revokeTarget.scope === 'device') {
        await onRevokeDevice?.(revokeTarget.device_id, revokeTarget.table_number, revokeTarget.pairing_label);
      } else if (revokeTarget.scope === 'table') {
        await onRevokeTable?.(revokeTarget.table_number);
      }
      setRevokeTarget(null);
    } finally {
      setRevokeBusy(false);
    }
  };

  const executeReassign = async (payload) => {
    if (reassignBusy) return;
    setReassignBusy(true);
    try {
      const res = await onReassignTablet?.(payload);
      if (res && typeof res === 'object' && (res.pairing_url || res.pairing_code || res.token)) {
        setReassignResult(res);
      } else if (res) {
        setReassignTarget(null);
        setReassignResult(null);
      }
    } finally {
      setReassignBusy(false);
    }
  };

  return (
    <div style={{ padding: '0 16px 16px', borderTop: '1px solid #2A4560' }}>
      {/* Fleet Summary & Top Controls */}
      <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontSize: 12, color: '#BDD0E2' }}>
            A Tablet Shows Full Names Once It Is Paired: Open Its Link While Signed In, Or Enter Any Staff PIN On The Tablet.
          </div>
          {displayStatus && (
            <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: 'rgba(16, 84, 174,0.14)', border: '1px solid rgba(16, 84, 174,0.45)', color: '#F2F7FF' }}>
                <Wifi size={12} aria-hidden="true" /> {fleetCounts.online} Online
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: 'rgba(148,163,184,0.12)', border: '1px solid rgba(148,163,184,0.35)', color: '#BDD0E2' }}>
                <WifiOff size={12} aria-hidden="true" /> {fleetCounts.offline} Offline
              </span>
              {fleetCounts.lowBattery > 0 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: 'rgba(239,68,68,0.2)', border: '1px solid rgba(248,113,113,0.65)', color: '#FCA5A5' }}>
                  <BatteryLow size={13} aria-hidden="true" /> {fleetCounts.lowBattery} Low Battery (&lt;= 15%)
                </span>
              )}
              {fleetCounts.syncDegraded > 0 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: 'rgba(239,68,68,0.16)', border: '1px solid rgba(248,113,113,0.55)', color: '#FCA5A5' }}>
                  <Wifi size={12} aria-hidden="true" /> {fleetCounts.syncDegraded} Polling
                </span>
              )}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {typeof onOpenQrScanner === 'function' && (
            <SatinButton
              variant="primary"
              size="md"
              onClick={() => onOpenQrScanner()}
              data-testid="fleet-scan-pairing-qr-btn"
              style={{ minHeight: 44 }}
            >
              <ScanLine size={15} aria-hidden="true" /> Scan Table QR
            </SatinButton>
          )}
          <SatinButton
            variant="secondary"
            size="md"
            onClick={() => setQrWizardTable(Number(tables[0]?.table_number || tables[0]?.number || 1))}
            style={{ minHeight: 44 }}
          >
            <QrCode size={15} aria-hidden="true" /> QR Pairing Wizard
          </SatinButton>
          <SatinButton
            variant="ghost"
            size="md"
            onClick={() => onRefreshStatus?.()}
            style={{ minHeight: 44 }}
          >
            <RefreshCw size={15} aria-hidden="true" /> Refresh Fleet
          </SatinButton>
          {canUnpair && (
            <SatinButton
              variant="danger"
              size="md"
              onClick={() => setRevokeTarget({ scope: 'all' })}
              style={{ minHeight: 44 }}
            >
              <ShieldOff size={15} aria-hidden="true" /> Unpair All Devices
            </SatinButton>
          )}
        </div>
      </div>

      {/* Per-Table Fleet Rows */}
      <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 10 }}>
        {tables.map((table) => {
          const tNum = table.table_number || table.number;
          const devices = displayStatus?.[tNum] || [];
          const isOnline = devices.some((d) => d.is_online);
          const isCopied = copiedTable === tNum;
          const isFocused = Boolean(
            focusTableId && (
              (table.id != null && String(table.id) === focusTableId)
              || focusTableId === `table-num-${tNum}`
            )
          );
          const lastPingAt = pingTimestamps?.[tNum] || null;
          const primaryDevice = devices[0] || null;
          const lowBatDevice = devices.map((d) => extractDeviceTelemetry(d)).find((tel) => tel.lowBattery) || null;
          const pendingDirectives = asArray(activeDirectives).filter((dir) => {
            if (!dir || dir.status === 'dismissed') return false;
            const targeted = dir.target_tables === 'all'
              || (Array.isArray(dir.target_tables) && dir.target_tables.map(Number).includes(Number(tNum)));
            if (!targeted) return false;
            return !(dir.acks && dir.acks[String(tNum)]);
          });
          const hasUrgentDirective = pendingDirectives.some((d) => d.priority === 'urgent');

          return (
            <SatinPanel
              key={tNum}
              depth="row"
              id={table.id ? `tablet-row-${table.id}` : `tablet-row-table-num-${tNum}`}
              aria-current={isFocused ? 'true' : undefined}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                padding: '12px 14px',
                border: isFocused ? '2px solid #1054AE' : undefined,
                boxShadow: isFocused ? '0 0 0 3px rgba(16, 84, 174, 0.35)' : undefined,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 14, fontWeight: 700, color: '#F2F7FF' }}>Table {tNum}</span>
                    {table.is_next_to_break === true && (
                      <span
                        data-testid={`next-to-break-badge-${tNum}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 8px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 800,
                          background: 'rgba(239,68,68,0.2)',
                          border: '1px solid #EF4444',
                          color: '#F2F7FF',
                        }}
                      >
                        Next To Break
                      </span>
                    )}
                    {devices.length > 0 && (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 8px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 700,
                          background: isOnline ? 'rgba(16, 84, 174,0.16)' : 'rgba(239,68,68,0.16)',
                          border: `1px solid ${isOnline ? 'rgba(16, 84, 174,0.5)' : 'rgba(248,113,113,0.5)'}`,
                          color: isOnline ? '#F2F7FF' : '#FCA5A5',
                        }}
                      >
                        {isOnline ? <Wifi size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />}
                        {isOnline ? 'Online' : 'Offline'}
                      </span>
                    )}
                    {lowBatDevice && (
                      <span
                        data-testid={`table-low-battery-alert-${tNum}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 8px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 700,
                          background: 'rgba(239,68,68,0.2)',
                          border: '1px solid rgba(248,113,113,0.65)',
                          color: '#FCA5A5',
                        }}
                      >
                        <BatteryLow size={12} aria-hidden="true" />
                        {lowBatDevice.pct !== null ? `Low Battery (${lowBatDevice.pct}%)` : 'Low Battery'}
                      </span>
                    )}
                    {pendingDirectives.length > 0 && (
                      <span
                        data-testid={`pending-directive-badge-${tNum}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 8px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 700,
                          background: hasUrgentDirective ? 'rgba(239,68,68,0.2)' : 'rgba(16,84,174,0.16)',
                          border: `1px solid ${hasUrgentDirective ? 'rgba(248,113,113,0.65)' : 'rgba(16,84,174,0.55)'}`,
                          color: hasUrgentDirective ? '#FCA5A5' : '#F2F7FF',
                        }}
                      >
                        <MessageSquare size={11} aria-hidden="true" />
                        {pendingDirectives.length} Pending Directive{pendingDirectives.length === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>

                  <div style={{ fontSize: 12, color: '#BDD0E2', lineHeight: 1.5, marginTop: 4 }}>
                    {!displayStatus ? (registryError ? 'Connection Status Unavailable' : 'Checking Pairing…') :
                      devices.length ? devices.map((d) => {
                        const tel = extractDeviceTelemetry(d);
                        const camLabel = tel.cameraPermission === 'granted'
                          ? 'Camera Ready'
                          : tel.cameraPermission === 'denied'
                            ? 'Camera Denied'
                            : tel.cameraPermission === 'prompt'
                              ? 'Camera Prompt'
                              : tel.cameraPermission === 'unavailable'
                                ? 'No Camera'
                                : null;
                        const camDanger = tel.cameraPermission === 'denied';
                        return (
                          <div key={d.device_id} style={{ marginBottom: 4 }}>
                            <div>
                              {d.pairing_label && `Tablet ${d.pairing_label} · `}Paired · {d.is_online ? 'Online' : 'Offline'}
                              {' · '}{formatLastSeen(d.last_heartbeat)}
                              {registryError ? ' · Status Refresh Failed' : ''}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                              {tel.lowBattery ? (
                                <span
                                  data-testid={`low-battery-badge-${tNum}`}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    padding: '2px 8px',
                                    borderRadius: 999,
                                    fontSize: 11,
                                    fontWeight: 700,
                                    background: 'rgba(239,68,68,0.2)',
                                    border: '1px solid rgba(248,113,113,0.65)',
                                    color: '#FCA5A5',
                                  }}
                                >
                                  <BatteryLow size={13} aria-hidden="true" /> {tel.pct !== null ? `${tel.pct}% Low` : 'Low Battery'}
                                </span>
                              ) : tel.charging === true ? (
                                <span
                                  data-testid={`battery-badge-${tNum}`}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    padding: '2px 8px',
                                    borderRadius: 999,
                                    fontSize: 11,
                                    fontWeight: 600,
                                    background: 'rgba(16, 84, 174,0.16)',
                                    border: '1px solid rgba(16, 84, 174,0.45)',
                                    color: '#F2F7FF',
                                  }}
                                >
                                  <BatteryCharging size={13} aria-hidden="true" />
                                  {tel.pct !== null ? `${tel.pct}% Charging` : 'Charging'}
                                </span>
                              ) : tel.pct !== null ? (
                                <span
                                  data-testid={`battery-badge-${tNum}`}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    padding: '2px 8px',
                                    borderRadius: 999,
                                    fontSize: 11,
                                    fontWeight: 600,
                                    background: 'rgba(16, 84, 174,0.12)',
                                    border: '1px solid rgba(16, 84, 174,0.35)',
                                    color: '#BDD0E2',
                                  }}
                                >
                                  <Battery size={13} aria-hidden="true" />
                                  {tel.pct}%
                                </span>
                              ) : null}

                              <span
                                data-testid={`sync-mode-badge-${tNum}`}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  fontSize: 11,
                                  fontWeight: 700,
                                  background: tel.syncMode === 'live'
                                    ? 'rgba(16, 84, 174,0.18)'
                                    : 'rgba(239,68,68,0.16)',
                                  border: `1px solid ${tel.syncMode === 'live' ? 'rgba(16, 84, 174,0.5)' : 'rgba(248,113,113,0.55)'}`,
                                  color: tel.syncMode === 'live' ? '#F2F7FF' : '#FCA5A5',
                                }}
                              >
                                {tel.syncMode === 'offline'
                                  ? <WifiOff size={12} aria-hidden="true" />
                                  : <Wifi size={12} aria-hidden="true" />}
                                {tel.syncMode === 'live' ? 'Live' : tel.syncMode === 'polling' ? 'Polling' : 'Offline'}
                              </span>

                              {camLabel && (
                                <span
                                  data-testid={`camera-status-badge-${tNum}`}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    padding: '2px 8px',
                                    borderRadius: 999,
                                    fontSize: 11,
                                    fontWeight: 600,
                                    background: camDanger ? 'rgba(239,68,68,0.18)' : 'rgba(16, 84, 174,0.12)',
                                    border: `1px solid ${camDanger ? 'rgba(248,113,113,0.6)' : 'rgba(16, 84, 174,0.35)'}`,
                                    color: camDanger ? '#FCA5A5' : '#BDD0E2',
                                  }}
                                >
                                  {camDanger || tel.cameraPermission === 'unavailable'
                                    ? <CameraOff size={12} aria-hidden="true" />
                                    : <Camera size={12} aria-hidden="true" />}
                                  {camLabel}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      }) : (registryError ? 'No Paired Tablet Has Checked In · Status Refresh Failed' : 'No Paired Tablet Has Checked In')}
                    {lastPingAt && (
                      <div style={{ fontSize: 11, color: '#F2F7FF', marginTop: 2 }}>
                        Ping Sent · {formatLastSeen(lastPingAt)}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Per-Table Actions (All >= 44px Touch Targets) */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {typeof onClaimTable === 'function' && (() => {
                  const localToken = venueId ? getDeviceCredential(venueId, tNum) : '';
                  const localPid = extractLocalCredentialPairingId(localToken);
                  const assignState = resolveTableAssignmentState(tNum, displayStatus, localPid);
                  const checking = displayStatus === null && !registryError;
                  const claimingThis = claimingTable === tNum;
                  return (
                    <SatinButton
                      variant={assignState.takenByOther ? 'secondary' : 'primary'}
                      size="sm"
                      disabled={checking || assignState.takenByOther || claimingTable !== null}
                      data-testid={`fleet-claim-table-${tNum}`}
                      onClick={() => {
                        requestTabletFullscreen().catch(() => {});
                        onClaimTable(tNum);
                      }}
                      style={{ minHeight: 44, opacity: assignState.takenByOther ? 0.55 : 1 }}
                    >
                      <Tablet size={13} aria-hidden="true" />
                      {claimingThis
                        ? `Assigning Table ${tNum}...`
                        : assignState.takenByOther
                          ? 'Position Taken'
                          : assignState.ownedByThisDevice
                            ? `Lock Table ${tNum}`
                            : `This Device Is Table ${tNum}`}
                    </SatinButton>
                  );
                })()}

                <SatinButton
                  variant={isCopied ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => onCopyUrl?.(tNum)}
                  style={{ minHeight: 44 }}
                >
                  {isCopied ? <><CheckCircle size={13} aria-hidden="true" /> Copied</> : <><Copy size={13} aria-hidden="true" /> Copy URL</>}
                </SatinButton>

                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setQrWizardTable(tNum)}
                  style={{ minHeight: 44 }}
                  aria-label={`QR Pair Table ${tNum}`}
                >
                  <QrCode size={13} aria-hidden="true" /> QR Pair
                </SatinButton>

                <a
                  href={`/commander/tablet/${tNum}?venue=${encodeURIComponent(venueId || '')}&preview=1`}
                  target={isStandalonePwaMode() ? undefined : '_blank'}
                  rel={isStandalonePwaMode() ? undefined : 'noopener noreferrer'}
                  className="cmd-satin-btn"
                  data-variant="ghost"
                  style={{
                    minHeight: 44,
                    minWidth: 44,
                    padding: '6px 10px',
                    textDecoration: 'none',
                  }}
                  title="Preview In New Tab"
                  aria-label="Preview In New Tab"
                >
                  <ExternalLink size={14} aria-hidden="true" />
                </a>

                {canManageFleet && onOpenDirective && (
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => onOpenDirective(tNum)}
                    style={{ minHeight: 44 }}
                  >
                    <Send size={13} aria-hidden="true" /> Send Directive
                  </SatinButton>
                )}

                {canManageFleet && (
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={pingingTable === tNum}
                    onClick={() => onPingTablet?.(tNum, primaryDevice?.device_id || null)}
                    style={{ minHeight: 44 }}
                  >
                    <Radio size={13} aria-hidden="true" /> {pingingTable === tNum ? 'Pinging...' : 'Ping Tablet'}
                  </SatinButton>
                )}

                {canManageFleet && primaryDevice && (
                  <SatinButton
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setReassignResult(null);
                      setReassignTarget({
                        device_id: primaryDevice.device_id,
                        pairing_label: primaryDevice.pairing_label,
                        from_table: tNum,
                      });
                    }}
                    style={{ minHeight: 44 }}
                  >
                    <ArrowRightLeft size={13} aria-hidden="true" /> Reassign
                  </SatinButton>
                )}

                {canUnpair && devices.length > 0 && (
                  <SatinButton
                    variant="danger"
                    size="sm"
                    onClick={() => setRevokeTarget(
                      primaryDevice && devices.length === 1
                        ? { scope: 'device', device_id: primaryDevice.device_id, pairing_label: primaryDevice.pairing_label, table_number: tNum }
                        : { scope: 'table', table_number: tNum }
                    )}
                    style={{ minHeight: 44 }}
                  >
                    <ShieldOff size={13} aria-hidden="true" /> Revoke Tablet
                  </SatinButton>
                )}
              </div>
            </SatinPanel>
          );
        })}
      </div>

      {/* Sub-Modals */}
      <QrPairingWizardModal
        open={qrWizardTable !== null}
        initialTable={qrWizardTable}
        tables={tables}
        venueId={venueId}
        onClose={closeQrWizard}
        onCopyUrl={onCopyUrl}
        onPaired={onRefreshStatus}
        setToast={setToast}
      />
      <RevokeConfirmModal
        target={revokeTarget}
        busy={revokeBusy}
        onConfirm={executeRevoke}
        onClose={closeRevokeModal}
      />
      <ReassignTabletModal
        target={reassignTarget}
        tables={tables}
        busy={reassignBusy}
        result={reassignResult}
        onConfirm={executeReassign}
        onClose={closeReassignModal}
        setToast={setToast}
      />
    </div>
  );
}
