/**
 * Printable All-Tables Pairing QR Wall Sheet Modal (Wave 4)
 * Lazy-loaded via next/dynamic({ ssr: false }) from pages/commander/table-tablets.js.
 *
 * Lets managers select all tables or a subset, mints 15-minute bulk pairing tokens
 * via POST /api/commander/dealer/device-token { action: 'fleet_pairing_sheet', venue_id, table_numbers },
 * renders an offline pure-SVG QR code grid with a live expiry countdown, and prints cleanly
 * via window.print() with a dedicated @media print wall-sheet layout.
 */
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { qrSymbol } from '../../../lib/commander/qrSymbol';
import {
  QrCode,
  Printer,
  Clock,
  Loader2,
  X,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import InlineStyle from '../shared/InlineStyle';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, asArray } from '../../../lib/commander/apiShape';

const DEFAULT_EXPIRY_MS = 15 * 60 * 1000;

export function formatCountdownMmSs(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function normalizePairingSheetItems(payload, venueId) {
  const d = payload && typeof payload === 'object' ? payload : {};
  const rawList = asArray(d.items).length > 0
    ? asArray(d.items)
    : asArray(d.sheets).length > 0
      ? asArray(d.sheets)
      : asArray(d.tokens).length > 0
        ? asArray(d.tokens)
        : asArray(d.entries);

  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';

  return rawList
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const tableNum = Number(item.table_number ?? item.number);
      if (!Number.isInteger(tableNum) || tableNum < 1) return null;
      const pairCode = String(item.pairing_code || '').trim();
      const rawUrl = String(item.pairing_url || item.qr_url || item.url || '').trim();
      let qrUrl = rawUrl;
      if (qrUrl && qrUrl.startsWith('/') && origin) {
        qrUrl = `${origin}${qrUrl}`;
      }
      if (!qrUrl) {
        const params = new URLSearchParams();
        if (venueId !== undefined && venueId !== null && venueId !== '') params.set('venue', String(venueId));
        if (pairCode) params.set('pair', pairCode);
        qrUrl = `${origin}/commander/tablet/${tableNum}${params.toString() ? `?${params.toString()}` : ''}`;
      }
      const rawLabel = String(item.pairing_label || item.label || '').trim();
      const pairingLabel = rawLabel || `Table ${tableNum} - 15m QR`;
      const rawExpiresIn = Number(item.expires_in_seconds ?? d.expires_in_seconds);
      return {
        table_number: tableNum,
        table_name: item.table_name ? String(item.table_name).trim() : `Table ${tableNum}`,
        pairing_label: pairingLabel,
        qr_url: qrUrl,
        expires_at: item.expires_at || d.expires_at || null,
        expires_in_seconds: Number.isFinite(rawExpiresIn) && rawExpiresIn > 0 ? rawExpiresIn : null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.table_number - b.table_number);
}

export function WallSheetQrSvg({ target, size = 152 }) {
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
      className="fleet-qr-svg"
      style={{ display: 'block', margin: '0 auto', borderRadius: 8 }}
    >
      <rect x="-4" y="-4" width={symbol.width} height={symbol.width} fill="#FFFFFF" />
      <path d={symbol.path} fill="#040D18" />
    </svg>
  );
}

const PRINT_SHEET_CSS = `
@media print {
  html, body {
    height: auto !important;
    overflow: visible !important;
    background: #FFFFFF !important;
    margin: 0 !important;
    padding: 0 !important;
  }
  body * {
    visibility: hidden !important;
  }
  .cmd-satin-scrim,
  .cmd-satin-sheet,
  [data-satin-dialog="fleet-pairing-qr-sheet"] {
    position: static !important;
    inset: auto !important;
    display: block !important;
    width: 100% !important;
    max-width: none !important;
    max-height: none !important;
    height: auto !important;
    overflow: visible !important;
    background: #FFFFFF !important;
    padding: 0 !important;
    margin: 0 !important;
    border: none !important;
    box-shadow: none !important;
  }
  .fleet-qr-print-sheet,
  .fleet-qr-print-sheet * {
    visibility: visible !important;
  }
  .fleet-qr-no-print {
    display: none !important;
  }
  .fleet-qr-print-sheet {
    position: static !important;
    display: block !important;
    width: 100% !important;
    max-width: none !important;
    max-height: none !important;
    height: auto !important;
    overflow: visible !important;
    background: #FFFFFF !important;
    color: #000000 !important;
    padding: 8mm !important;
    margin: 0 !important;
    border: none !important;
    box-shadow: none !important;
  }
  .fleet-qr-print-header {
    color: #000000 !important;
    border-bottom: 2px solid #000000 !important;
    padding-bottom: 4mm !important;
    margin-bottom: 5mm !important;
  }
  .fleet-qr-print-grid {
    display: grid !important;
    grid-template-columns: repeat(3, 1fr) !important;
    gap: 5mm !important;
  }
  .fleet-qr-print-sheet.rail-layout .fleet-qr-print-grid {
    grid-template-columns: repeat(4, 1fr) !important;
    gap: 3mm !important;
  }
  .fleet-qr-print-card {
    background: #FFFFFF !important;
    color: #000000 !important;
    border: 2px solid #000000 !important;
    border-radius: 6px !important;
    padding: 4mm !important;
    break-inside: avoid !important;
    page-break-inside: avoid !important;
    text-align: center !important;
  }
  .fleet-qr-print-sheet.rail-layout .fleet-qr-print-card {
    border-style: dashed !important;
    border-width: 1px !important;
    padding: 2.5mm !important;
  }
  .fleet-qr-print-card * {
    color: #000000 !important;
  }
}
`.trim();

export default function FleetPairingQrSheetModal({
  open = false,
  tables = [],
  venueId,
  venueName = '',
  onClose,
  setToast,
}) {
  const availableTableNumbers = useMemo(() => {
    const nums = asArray(tables)
      .map((t) => Number(t?.table_number ?? t?.number))
      .filter((n) => Number.isInteger(n) && n > 0);
    const unique = [...new Set(nums)].sort((a, b) => a - b);
    if (unique.length > 0) return unique;
    return Array.from({ length: 20 }, (_, i) => i + 1);
  }, [tables]);

  const [selectedTables, setSelectedTables] = useState([]);
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [sheetItems, setSheetItems] = useState([]);
  const [expiresAtMs, setExpiresAtMs] = useState(null);
  const [nowMs, setNowMs] = useState(0);
  const [printLayout, setPrintLayout] = useState('wall'); // 'wall' | 'rail'

  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setSelectedTables(availableTableNumbers);
      setErrorMsg('');
    }
  }, [open, availableTableNumbers]);

  useEffect(() => {
    if (!open || !expiresAtMs) return undefined;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [open, expiresAtMs]);

  const selectedSet = useMemo(() => new Set(selectedTables), [selectedTables]);

  const toggleTable = useCallback((tableNum) => {
    setSelectedTables((prev) => {
      const next = prev.includes(tableNum)
        ? prev.filter((n) => n !== tableNum)
        : [...prev, tableNum];
      return next.sort((a, b) => a - b);
    });
  }, []);

  const selectRange = useCallback((minNum, maxNum) => {
    const inRange = availableTableNumbers.filter((n) => n >= minNum && n <= maxNum);
    setSelectedTables(inRange);
  }, [availableTableNumbers]);

  const handleGenerateSheet = useCallback(async () => {
    if (selectedTables.length === 0 || generating) return;
    setGenerating(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/dealer/device-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'fleet_pairing_sheet',
          venue_id: venueId,
          table_numbers: selectedTables,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const msg = apiError(json, 'Could Not Generate Pairing QR Sheet');
        setErrorMsg(msg);
        setToast?.({ type: 'error', text: msg });
        return;
      }
      const d = apiData(json);
      const items = normalizePairingSheetItems(d, venueId);
      if (items.length === 0) {
        setErrorMsg('No Pairing QR Codes Were Returned For The Selected Tables.');
        return;
      }
      const parsedExpiry = Date.parse(String(d.expires_at || items[0]?.expires_at || ''));
      const expiresInSec = Number(d.expires_in_seconds ?? items[0]?.expires_in_seconds);
      const resolvedExpiryMs = Number.isFinite(parsedExpiry)
        ? parsedExpiry
        : Number.isFinite(expiresInSec) && expiresInSec > 0
          ? (Date.now() + expiresInSec * 1000)
          : (Date.now() + DEFAULT_EXPIRY_MS);
      setSheetItems(items);
      setExpiresAtMs(resolvedExpiryMs);
      setNowMs(Date.now());
      setToast?.({
        type: 'success',
        text: `Pairing QR Sheet Ready For ${items.length} Table${items.length === 1 ? '' : 's'} (15 Min Expiry)`,
      });
    } catch {
      const msg = 'Network Error Generating Pairing QR Sheet';
      setErrorMsg(msg);
      setToast?.({ type: 'error', text: msg });
    } finally {
      setGenerating(false);
    }
  }, [selectedTables, generating, venueId, setToast]);

  const remainingSeconds = expiresAtMs
    ? (nowMs > 0 ? Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000)) : Math.floor(DEFAULT_EXPIRY_MS / 1000))
    : 0;
  const isExpired = Boolean(sheetItems.length > 0 && expiresAtMs && nowMs > 0 && remainingSeconds <= 0);
  const isExpiringSoon = Boolean(sheetItems.length > 0 && expiresAtMs && nowMs > 0 && remainingSeconds > 0 && remainingSeconds <= 120);

  const handlePrintWallSheet = () => {
    if (typeof window === 'undefined' || typeof window.print !== 'function') return;
    window.print();
  };

  return (
    <SatinDialog
      id="fleet-pairing-qr-sheet"
      open={open}
      onDismiss={onClose}
      label="Printable Pairing QR Wall Sheet"
      style={{ maxWidth: 960, width: '100%', maxHeight: '90vh', overflowY: 'auto', padding: 20 }}
    >
      <InlineStyle css={PRINT_SHEET_CSS} />

      {/* Modal Header (Hidden In Print) */}
      <div className="fleet-qr-no-print" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <QrCode size={20} style={{ color: 'var(--sd-text, #F2F7FF)' }} aria-hidden="true" />
          <div>
            <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#F2F7FF' }}>
              Pairing QR Wall Sheet
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: '#BDD0E2' }}>
              Select Tables To Mint 15-Minute Bulk Pairing QR Codes For Rapid Floor Tablet Setup.
            </p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          size="md"
          onClick={onClose}
          aria-label="Close Pairing QR Wall Sheet"
          style={{ minHeight: 44, minWidth: 44, padding: '8px 10px' }}
        >
          <X size={18} aria-hidden="true" />
        </SatinButton>
      </div>

      {/* Table Selector Controls (Hidden In Print) */}
      <SatinPanel depth="inset" className="fleet-qr-no-print" style={{ padding: 14, marginBottom: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>
            Select Tables ({selectedTables.length} Of {availableTableNumbers.length} Selected)
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => setSelectedTables(availableTableNumbers)}
              className="min-h-[44px] sm:min-h-[36px]"
            >
              Select All
            </SatinButton>
            {availableTableNumbers.length > 10 && (
              <>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => selectRange(1, 10)}
                  className="min-h-[44px] sm:min-h-[36px]"
                >
                  Tables 1 - 10
                </SatinButton>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => selectRange(11, 20)}
                  className="min-h-[44px] sm:min-h-[36px]"
                >
                  Tables 11 - 20
                </SatinButton>
              </>
            )}
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => setSelectedTables([])}
              className="min-h-[44px] sm:min-h-[36px]"
            >
              Clear
            </SatinButton>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 150, overflowY: 'auto' }}>
          {availableTableNumbers.map((num) => (
            <SatinChip
              key={num}
              selected={selectedSet.has(num)}
              onClick={() => toggleTable(num)}
              className="min-h-[44px] sm:min-h-[36px]"
            >
              Table {num}
            </SatinChip>
          ))}
        </div>

        <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <SatinButton
            variant="primary"
            size="md"
            disabled={generating || selectedTables.length === 0}
            onClick={handleGenerateSheet}
            data-testid="generate-pairing-qr-sheet-btn"
            style={{ minHeight: 44 }}
          >
            {generating
              ? <Loader2 size={15} aria-hidden="true" style={{ animation: 'spin 1s linear infinite' }} />
              : sheetItems.length > 0
                ? <RefreshCw size={15} aria-hidden="true" />
                : <QrCode size={15} aria-hidden="true" />}
            {generating
              ? 'Generating QR Wall Sheet...'
              : sheetItems.length > 0
                ? 'Regenerate Pairing QR Sheet'
                : `Generate Pairing QR Sheet (${selectedTables.length})`}
          </SatinButton>

          {sheetItems.length > 0 && (
            <>
              <div role="group" aria-label="Print Layout Mode" style={{ display: 'inline-flex', gap: 6 }}>
                <SatinButton
                  variant={printLayout === 'wall' ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => setPrintLayout('wall')}
                  data-testid="qr-layout-wall-btn"
                  style={{ minHeight: 44 }}
                >
                  Wall Sheet
                </SatinButton>
                <SatinButton
                  variant={printLayout === 'rail' ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => setPrintLayout('rail')}
                  data-testid="qr-layout-rail-btn"
                  style={{ minHeight: 44 }}
                >
                  Rail Labels (Compact)
                </SatinButton>
              </div>
              <SatinButton
                variant="secondary"
                size="md"
                disabled={isExpired}
                onClick={handlePrintWallSheet}
                data-testid="print-qr-wall-sheet-btn"
                style={{ minHeight: 44 }}
              >
                <Printer size={15} aria-hidden="true" />
                {printLayout === 'rail' ? 'Print Rail Labels' : 'Print QR Wall Sheet'}
              </SatinButton>
            </>
          )}

          {sheetItems.length > 0 && expiresAtMs && (
            <span
              data-testid="pairing-sheet-countdown"
              style={{
                marginLeft: 'auto',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 12px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 800,
                fontFamily: 'monospace',
                background: isExpired || isExpiringSoon ? 'rgba(239, 68, 68, 0.2)' : 'rgba(16, 84, 174, 0.2)',
                border: `1px solid ${isExpired || isExpiringSoon ? 'rgba(239, 68, 68, 0.7)' : 'rgba(16, 84, 174, 0.6)'}`,
                color: isExpired || isExpiringSoon ? '#FCA5A5' : '#F2F7FF',
              }}
            >
              <Clock size={14} aria-hidden="true" />
              {isExpired ? 'Expired - Regenerate Sheet' : `Expires In ${formatCountdownMmSs(remainingSeconds)}`}
            </span>
          )}
        </div>
      </SatinPanel>

      {errorMsg && (
        <div
          role="alert"
          className="fleet-qr-no-print"
          style={{
            marginBottom: 12,
            padding: '10px 14px',
            borderRadius: 10,
            background: 'rgba(239, 68, 68, 0.16)',
            border: '1px solid rgba(239, 68, 68, 0.55)',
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

      {/* Printable All-Tables Wall Sheet Grid */}
      {sheetItems.length > 0 ? (
        <div
          className={`fleet-qr-print-sheet${printLayout === 'rail' ? ' rail-layout' : ''}`}
          data-print-layout={printLayout}
          style={{ background: '#061321', borderRadius: 12, border: '1px solid #2A4560', padding: 16 }}
        >
          <div className="fleet-qr-print-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 14, paddingBottom: 10, borderBottom: '1px solid #2A4560' }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 900, color: '#F2F7FF', textTransform: 'uppercase', letterSpacing: 0.6 }}>
                {venueName || 'Club Commander'} - Table Tablet Pairing QR Sheet
              </div>
              <div style={{ fontSize: 12, color: '#BDD0E2', marginTop: 2 }}>
                Scan Each Table QR Code With That Table Tablet Camera To Pair Automatically. Codes Expire In 15 Minutes.
              </div>
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: isExpired ? '#FCA5A5' : '#F2F7FF' }}>
              <CheckCircle2 size={14} aria-hidden="true" />
              {sheetItems.length} Table{sheetItems.length === 1 ? '' : 's'}
              {expiresAtMs ? ` · Valid Until ${new Date(expiresAtMs).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : ''}
            </div>
          </div>

          <div
            className="fleet-qr-print-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(185px, 1fr))',
              gap: 12,
            }}
          >
            {sheetItems.map((item) => (
              <div
                key={item.table_number}
                className="fleet-qr-print-card"
                data-testid={`pairing-qr-tile-${item.table_number}`}
                style={{
                  background: '#0A1829',
                  border: '1px solid #445E77',
                  borderRadius: 12,
                  padding: 12,
                  textAlign: 'center',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 18, fontWeight: 900, color: '#F2F7FF', letterSpacing: 0.4 }}>
                  Table {item.table_number}
                </div>
                {item.table_name && item.table_name !== `Table ${item.table_number}` && (
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#BDD0E2', marginTop: -4 }}>
                    {item.table_name}
                  </div>
                )}
                <div style={{ padding: printLayout === 'rail' ? 4 : 6, borderRadius: 10, background: '#FFFFFF' }}>
                  <WallSheetQrSvg target={item.qr_url} size={printLayout === 'rail' ? 104 : 148} />
                </div>
                <div
                  data-testid={`pairing-qr-label-${item.table_number}`}
                  style={{ fontSize: 11, fontWeight: 800, fontFamily: 'monospace', color: '#F2F7FF', letterSpacing: 0.6 }}
                >
                  {item.pairing_label || `Table ${item.table_number} - 15m QR`}
                </div>
                <div style={{ fontSize: 10, color: '#9FB3C8' }}>
                  Scan To Pair Table {item.table_number} · Codes Expire In 15 Minutes
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div
          className="fleet-qr-no-print"
          style={{
            padding: '28px 16px',
            borderRadius: 12,
            border: '1px dashed #445E77',
            background: '#061321',
            textAlign: 'center',
            color: '#BDD0E2',
            fontSize: 13,
          }}
        >
          Choose Your Tables Above And Click Generate Pairing QR Sheet To Create A Printable Wall Sheet.
        </div>
      )}
    </SatinDialog>
  );
}
