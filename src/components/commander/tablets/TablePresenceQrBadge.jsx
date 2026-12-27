/**
 * Rotating 5-Minute `TBLPRES1` At-Seat Presence QR Badge (P3-28 / P3-29)
 *
 * - Collapsed by default behind an `"At-Seat QR"` toolbar pill so zero extra
 *   network requests fire on mount and zero secondary text clutters the felt.
 * - While open, fetches `/api/commander/tables/${tableId || tableNumber}/presence-token?venue_id=${venueId}`
 *   every 4 minutes and renders the crisp QR symbol via `@smarter-poker/commander-shared/lib/commander/qrSymbol`.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { QrCode, RefreshCw, X } from 'lucide-react';
import { qrImageUrl } from '@smarter-poker/commander-shared/lib/commander/qrSymbol.js';
import { SatinButton } from '../shared/Satin';
import { apiData } from '../../../lib/commander/apiShape';

export const PRESENCE_TOKEN_REFRESH_MS = 4 * 60 * 1000;

export default function TablePresenceQrBadge({
  tableId = null,
  tableNumber,
  venueId,
  preview = false,
  fetchFn = null,
}) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState('');
  const [qrTarget, setQrTarget] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [loading, setLoading] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  const tableRef = tableId || tableNumber;

  const loadPresenceToken = useCallback(async (signal) => {
    if (!tableRef || !venueId) return;
    setLoading(true);
    try {
      const url = `/api/commander/tables/${encodeURIComponent(String(tableRef))}/presence-token?venue_id=${encodeURIComponent(String(venueId))}`;
      const requester = typeof fetchFn === 'function' ? fetchFn : fetch;
      const opts = signal ? { signal } : {};
      const res = await requester(url, opts);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUnavailable(true);
        return;
      }
      const d = apiData(json);
      const rawToken = String(d?.token || d?.presence_token || json?.token || '').trim();
      const target = String(d?.qr_url || d?.url || d?.qr_payload || rawToken).trim();
      if (target) {
        setToken(rawToken || target);
        setQrTarget(target);
        setExpiresAt(String(d?.expires_at || '').trim());
        setUnavailable(false);
      } else {
        setUnavailable(true);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setUnavailable(true);
      }
    } finally {
      setLoading(false);
    }
  }, [tableRef, venueId, fetchFn]);

  useEffect(() => {
    if (!open || preview || !tableRef || !venueId) return undefined;
    const ctrl = new AbortController();
    loadPresenceToken(ctrl.signal);
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadPresenceToken(ctrl.signal);
    }, PRESENCE_TOKEN_REFRESH_MS);
    return () => {
      ctrl.abort();
      clearInterval(interval);
    };
  }, [open, preview, tableRef, venueId, loadPresenceToken]);

  const qrDataUri = useMemo(() => {
    if (!qrTarget) return '';
    try {
      return qrImageUrl(qrTarget, { quietZone: 3 });
    } catch {
      return '';
    }
  }, [qrTarget]);

  if (!tableRef) return null;

  return (
    <div style={{ position: 'relative', display: 'inline-flex' }}>
      <SatinButton
        variant={open ? 'primary' : 'secondary'}
        type="button"
        disabled={preview || !venueId}
        data-testid="tablet-at-seat-qr-toggle"
        aria-expanded={open}
        aria-label="At-Seat QR"
        onClick={() => setOpen((prev) => !prev)}
        className={open ? 'tt-tool-btn tt-tool-btn--pri' : 'tt-tool-btn'}
      >
        <QrCode size={14} color={open ? 'currentColor' : '#1054AE'} /> At-Seat QR
      </SatinButton>

      {open && (
        <div
          role="dialog"
          aria-label="At-Seat Presence QR"
          data-testid="tablet-at-seat-qr-popover"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 'calc(100% + 8px)',
            right: 0,
            width: 248,
            padding: 14,
            borderRadius: 14,
            background: '#0A1829',
            border: '1px solid #1054AE',
            boxShadow: '0 16px 36px rgba(0, 0, 0, 0.65)',
            zIndex: 60,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: '#F2F7FF', letterSpacing: 0.4 }}>
              At-Seat Presence QR
            </span>
            <button
              type="button"
              aria-label="Close At-Seat QR"
              onClick={() => setOpen(false)}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#BDD0E2',
                cursor: 'pointer',
                padding: 4,
                display: 'inline-flex',
              }}
            >
              <X size={15} />
            </button>
          </div>

          {qrDataUri ? (
            <img
              src={qrDataUri}
              alt="Rotating At-Seat Presence QR"
              data-testid="tablet-at-seat-qr-image"
              style={{
                width: 176,
                height: 176,
                borderRadius: 10,
                background: '#FFFFFF',
                padding: 6,
              }}
            />
          ) : (
            <div
              style={{
                width: 176,
                height: 176,
                borderRadius: 10,
                background: '#040D18',
                border: '1px solid #354D66',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                padding: 12,
                fontSize: 12,
                fontWeight: 700,
                color: '#BDD0E2',
              }}
            >
              {loading ? 'Loading Rotating QR...' : unavailable ? 'Presence QR Ready On Pair' : 'Preparing QR...'}
            </div>
          )}

          {token && (
            <div
              data-testid="tablet-at-seat-qr-token"
              style={{
                width: '100%',
                fontSize: 10,
                fontFamily: 'monospace',
                color: '#BDD0E2',
                textAlign: 'center',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={token}
            >
              {token}
            </div>
          )}

          <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: '#9FB3C8' }}>
              {expiresAt ? 'Rotates Every 5 Min' : '5-Min Signed Token'}
            </span>
            <SatinButton
              variant="secondary"
              type="button"
              size="sm"
              disabled={loading}
              aria-label="Refresh At-Seat QR"
              onClick={() => loadPresenceToken()}
              style={{ padding: '4px 8px', minHeight: 28, fontSize: 11, fontWeight: 700 }}
            >
              <RefreshCw size={12} /> Refresh
            </SatinButton>
          </div>
        </div>
      )}
    </div>
  );
}
