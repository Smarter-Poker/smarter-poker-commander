/**
 * GlobalFloorCallOverlay
 *
 * Room-wide red flashing Floor Call alert mounted across ALL Club Commander
 * computers, tablets, kiosks, and wall displays EXCEPT the Cashier terminal
 * (`/commander/cashier*`, `/commander/displays/cashier-customer*`, and cashier role).
 *
 * When a dealer pushes the Floor button (or any floor call is pending / active),
 * every non-cashier device in the room flashes red with the Table Number until
 * floor staff clicks "Clear Floor Call", resolving the call across all devices.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import { Bell, CheckCircle2, Loader2 } from 'lucide-react';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { tvCredentialHeaders, getDeviceCredential, DEVICE_CREDENTIAL_HEADER } from '../../../lib/commander/deviceCredentialClient';
import { canRoleAccessRoute } from '../../../lib/commander/roleAccess';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';
import { asArray, readJson } from '../../../lib/commander/apiShape';
import { SatinButton } from './Satin';
import InlineStyle from './InlineStyle';

const ACTIVE_STATUSES = new Set(['pending', 'acknowledged', 'en_route']);

const REASON_LABELS = {
  floor_request: 'Floor Assist',
  floor_assistance: 'Floor Assist',
  dispute: 'Ruling / Dispute',
  chip_fill: 'Chip Fill',
  buyin: 'Buy-In',
  player_issue: 'Player Issue',
  security: 'Security',
  food_beverage: 'Food & Drink',
  table_change: 'Table Change',
  dealer_relief: 'Dealer Relief',
  maintenance: 'Maintenance',
  time_collection: 'Time Collection',
};

export function isCashierExcludedPath(pathname) {
  const clean = String(pathname || '').split('?')[0].toLowerCase().replace(/\/+$/, '');
  if (!clean) return false;
  if (clean === '/commander/cashier' || clean.startsWith('/commander/cashier/')) return true;
  if (clean.includes('/displays/cashier-customer') || clean.includes('/cashier-customer')) return true;
  if (clean === '/commander/login' || clean === '/commander/displays/pair' || clean === '/commander/register') return true;
  return false;
}

export function isCashierRole(staff) {
  return String(staff?.role || '').trim().toLowerCase() === 'cashier';
}

function readStoredStaff() {
  try {
    const raw = getStaffSession();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function formatCallElapsed(createdAt, nowMs) {
  if (!createdAt || !nowMs) return '';
  const sec = Math.max(0, Math.floor((nowMs - new Date(createdAt).getTime()) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s < 10 ? '0' : ''}${s}s`;
}

function formatReasonLabel(reason) {
  if (!reason) return 'Floor Call';
  return REASON_LABELS[reason] || String(reason).replace(/_/g, ' ');
}

export default function GlobalFloorCallOverlay({
  venueId: propVenueId = null,
  canClear: propCanClear,
  fetcher = null,
  screenName = '',
  isPreview = false,
  positionMode = 'fixed',
}) {
  const router = useRouter();
  const [staff, setStaff] = useState(() => readStoredStaff());
  const [activeCalls, setActiveCalls] = useState([]);
  const [clearingId, setClearingId] = useState(null);
  const [clearError, setClearError] = useState('');
  const [nowMs, setNowMs] = useState(null);
  const mountedRef = useRef(true);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    mountedRef.current = true;
    const syncStaff = () => {
      if (mountedRef.current) setStaff(readStoredStaff());
    };
    syncStaff();
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', syncStaff);
      window.addEventListener('focus', syncStaff);
    }
    return () => {
      mountedRef.current = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', syncStaff);
        window.removeEventListener('focus', syncStaff);
      }
    };
  }, [router.asPath]);

  const pathname = router?.pathname || (typeof window !== 'undefined' ? window.location?.pathname || '' : '');
  const cleanPathname = String(pathname || '').split('?')[0].toLowerCase().replace(/\/+$/, '');
  const isFloorCallsBoard = cleanPathname === '/commander/floor-calls';
  const isUnstaffedPatronKiosk =
    (cleanPathname === '/commander/kiosk' || cleanPathname.startsWith('/commander/kiosk/')) && !staff;
  const excluded = Boolean(
    isPreview
    || isFloorCallsBoard
    || isUnstaffedPatronKiosk
    || isCashierExcludedPath(pathname)
    || String(screenName || '').toLowerCase() === 'cashier-customer'
    || isCashierRole(staff)
  );

  const resolvedVenueId = propVenueId || staff?.venue_id || null;
  const effectiveCanClear = propCanClear !== undefined
    ? Boolean(propCanClear)
    : Boolean(staff && canRoleAccessRoute(staff.role, '/commander/floor-calls'));

  const fetchActiveCalls = useCallback(async () => {
    if (excluded || !resolvedVenueId) {
      if (mountedRef.current) setActiveCalls([]);
      return;
    }
    try {
      let res;
      const url = `/api/commander/floor-calls?status=pending,acknowledged,en_route&venue_id=${encodeURIComponent(resolvedVenueId)}`;
      if (typeof fetcherRef.current === 'function') {
        res = await fetcherRef.current(url);
      } else if (!effectiveCanClear && !staff) {
        // Passive device read (TV display / kiosk): attach stored device credential via
        // plain fetch so a transient or unconfigured 401 never triggers TV revocation.
        let deviceHeaders = tvCredentialHeaders(null, resolvedVenueId);
        if (!deviceHeaders[DEVICE_CREDENTIAL_HEADER]) {
          const roomTok = getDeviceCredential(resolvedVenueId, null);
          if (roomTok) deviceHeaders = { [DEVICE_CREDENTIAL_HEADER]: roomTok };
        }
        if (!deviceHeaders[DEVICE_CREDENTIAL_HEADER]) return;
        res = await fetch(url, { headers: deviceHeaders });
      } else {
        res = await commanderFetch(url);
      }
      if (!res || !res.ok) return;
      const json = await readJson(res);
      if (!mountedRef.current || !json?.success) return;
      const rows = asArray(json.data).filter((c) => c && ACTIVE_STATUSES.has(c.status || 'pending'));
      rows.sort((a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime());
      setActiveCalls(rows);
      if (rows.length === 0) setClearError('');
    } catch {
      // Transient poll errors leave current state intact until next sync
    }
  }, [excluded, resolvedVenueId]);

  useCommanderSync(excluded ? null : resolvedVenueId, fetchActiveCalls, { entities: ['floor_calls'] });

  useEffect(() => {
    if (excluded || !resolvedVenueId) {
      setActiveCalls([]);
      return undefined;
    }
    fetchActiveCalls();
    const poll = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        fetchActiveCalls();
      }
    }, 10000);
    return () => clearInterval(poll);
  }, [excluded, resolvedVenueId, fetchActiveCalls]);

  useEffect(() => {
    if (activeCalls.length === 0) return undefined;
    setNowMs(Date.now());
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [activeCalls.length]);

  const handleClearCall = async (call) => {
    if (!call?.id || clearingId) return;
    setClearingId(call.id);
    setClearError('');
    try {
      const doFetch = typeof fetcherRef.current === 'function' ? fetcherRef.current : commanderFetch;
      const putStatus = (status, resolution) => doFetch('/api/commander/floor-calls', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: call.id, status, ...(resolution ? { resolution } : {}) }),
      });

      let res = await putStatus('resolved', 'Cleared');
      if (res.status === 409 && ['owner', 'manager', 'admin'].includes(String(staff?.role || '').toLowerCase())) {
        const rel = await putStatus('pending');
        if (rel.ok) {
          res = await putStatus('resolved', 'Cleared');
        }
      }
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const msg = (typeof json?.error === 'string' && json.error)
          || json?.error?.message
          || 'Could Not Clear Floor Call';
        if (mountedRef.current) setClearError(msg);
        await fetchActiveCalls();
        return;
      }
      if (mountedRef.current) {
        setActiveCalls((prev) => prev.filter((c) => String(c.id) !== String(call.id)));
      }
      broadcastChange('floor_calls');
    } catch {
      if (mountedRef.current) setClearError('Connection Error. Tap Clear Floor Call To Retry.');
    } finally {
      if (mountedRef.current) setClearingId(null);
    }
  };

  if (excluded || !resolvedVenueId || activeCalls.length === 0) {
    return null;
  }

  return (
    <div
      role="alert"
      aria-live="assertive"
      data-global-floor-call-alert="true"
      className="no-print cmd-global-floor-call-bar"
      style={{
        position: positionMode === 'sticky' ? 'sticky' : 'fixed',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 99990,
        padding: '10px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        borderBottom: '3px solid #FCA5A5',
        boxShadow: '0 8px 32px rgba(220, 38, 38, 0.72)',
      }}
    >
      {activeCalls.map((call) => {
        const tableLabel = Number(call.table_number) > 0 ? `TABLE ${call.table_number}` : 'DESK / KIOSK';
        const elapsed = formatCallElapsed(call.created_at, nowMs);
        const busy = clearingId === call.id;
        return (
          <div
            key={call.id}
            data-floor-call-table={call.table_number ?? ''}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
              maxWidth: 1400,
              width: '100%',
              margin: '0 auto',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span
                aria-hidden="true"
                className="cmd-global-floor-call-icon"
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 999,
                  background: 'rgba(255, 255, 255, 0.18)',
                  border: '2px solid #FFFFFF',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <Bell size={20} color="#FFFFFF" />
              </span>
              <span style={{ fontSize: 22, fontWeight: 900, letterSpacing: 1, color: '#FFFFFF', lineHeight: 1.1 }}>
                FLOOR CALL · {tableLabel}
              </span>
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 800,
                  color: '#FFFFFF',
                  background: 'rgba(0, 0, 0, 0.3)',
                  border: '1px solid rgba(255, 255, 255, 0.45)',
                  borderRadius: 999,
                  padding: '3px 10px',
                }}
              >
                {formatReasonLabel(call.reason)}{elapsed ? ` · ${elapsed}` : ''}
              </span>
            </div>

            {effectiveCanClear && (
              <SatinButton
                type="button"
                variant="secondary"
                disabled={Boolean(clearingId)}
                onClick={() => handleClearCall(call)}
                aria-label={`Clear Floor Call For ${tableLabel}`}
                style={{
                  minHeight: 44,
                  padding: '0 18px',
                  fontSize: 14,
                  fontWeight: 800,
                  color: '#FFFFFF',
                  gap: 6,
                  flexShrink: 0,
                }}
              >
                {busy
                  ? <Loader2 size={16} style={{ animation: 'cmdFloorCallSpin 1s linear infinite' }} aria-hidden="true" />
                  : <CheckCircle2 size={16} aria-hidden="true" />}
                {busy ? 'Clearing...' : 'Clear Floor Call'}
              </SatinButton>
            )}
          </div>
        );
      })}

      {clearError && (
        <p style={{ margin: '0 auto', maxWidth: 1400, width: '100%', fontSize: 12, fontWeight: 700, color: '#FEE2E2' }}>
          {clearError}
        </p>
      )}

      <InlineStyle css={`
        @keyframes cmdFloorCallFlash {
          0%, 100% { background: #DC2626; box-shadow: 0 8px 34px rgba(239, 68, 68, 0.85); }
          50% { background: #7F1D1D; box-shadow: 0 4px 16px rgba(127, 29, 29, 0.55); }
        }
        @keyframes cmdFloorCallSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .cmd-global-floor-call-bar {
          background: #DC2626;
          animation: cmdFloorCallFlash 0.85s ease-in-out infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .cmd-global-floor-call-bar { animation: none; background: #B91C1C; }
        }
      `} />
    </div>
  );
}
