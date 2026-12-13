/**
 * TabletAuditDrawer (Wave 4)
 * Lazy-loaded via next/dynamic({ ssr: false }) on /commander/tablet/[tableNumber].
 *
 * Fetches GET /api/commander/tables/${tableNumber}/audit-drawer?limit=25 using
 * ONLY the explicit ephemeral `staffSession` prop held in parent React state
 * (never reads browser storage) and lists the last 25 table events.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { AlertTriangle, Clock, Loader2, Lock, RefreshCw, Shield, X } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { apiData, apiError, asArray } from '../../../lib/commander/apiShape';

function serializeStaffSession(session) {
  if (!session) return '';
  if (typeof session === 'string') return session.trim();
  if (typeof session === 'object') {
    try {
      return JSON.stringify(session);
    } catch {
      return '';
    }
  }
  return '';
}

function formatEventTime(iso) {
  if (!iso) return '--:--';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '--:--';
  try {
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  } catch {
    return '--:--';
  }
}

function formatKindLabel(kind, action) {
  const raw = String(kind || action || 'Event').replace(/[_-]+/g, ' ').trim();
  if (!raw) return 'Event';
  return raw.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

export default function TabletAuditDrawer({
  open = false,
  onClose,
  tableNumber,
  venueId = '',
  staffSession = null,
  fetchFn = null,
  onRequirePin = null,
}) {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [needsPin, setNeedsPin] = useState(false);
  const onRequirePinRef = useRef(onRequirePin);
  onRequirePinRef.current = onRequirePin;

  const loadAudit = useCallback(async (signal) => {
    if (!open || !tableNumber) return;
    const sessionHeader = serializeStaffSession(staffSession);
    if (!sessionHeader) {
      setEvents([]);
      setLoading(false);
      setNeedsPin(true);
      setErrorText('Staff PIN Required To View Table Audit Log.');
      onRequirePinRef.current?.();
      return;
    }
    setLoading(true);
    setErrorText('');
    setNeedsPin(false);
    try {
      const headers = { 'x-staff-session': sessionHeader };
      const url = `/api/commander/tables/${encodeURIComponent(tableNumber)}/audit-drawer?limit=25${venueId ? `&venue_id=${encodeURIComponent(venueId)}` : ''}`;
      const send = typeof fetchFn === 'function' ? fetchFn : (...a) => fetch(...a);
      const opts = signal instanceof AbortSignal ? { headers, signal } : { headers };
      const res = await send(url, opts);
      const json = await res.json().catch(() => null);
      if (res.status === 401 || res.status === 403) {
        setEvents([]);
        setNeedsPin(true);
        setErrorText('Staff PIN Required To View Table Audit Log.');
        return;
      }
      if (!res.ok || !json?.success) {
        setErrorText(apiError(json, 'Could Not Load Table Audit Log.'));
        return;
      }
      const d = apiData(json);
      setEvents(asArray(d.events));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setErrorText('Connection Error - Could Not Load Audit Log.');
      }
    } finally {
      setLoading(false);
    }
  }, [open, tableNumber, venueId, staffSession, fetchFn]);

  useEffect(() => {
    if (!open) {
      setEvents([]);
      setErrorText('');
      setNeedsPin(false);
      return undefined;
    }
    const ctrl = new AbortController();
    loadAudit(ctrl.signal);
    return () => ctrl.abort();
  }, [open, loadAudit]);

  if (!open) return null;

  return (
    <SatinDialog
      id="tablet-audit-drawer"
      open={open}
      onDismiss={() => onClose?.()}
      label={`Table ${tableNumber} Audit Log`}
      sheetClassName="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-xl max-h-[88vh] overflow-y-auto p-5 shadow-2xl text-[#F2F7FF]"
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <Shield className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="text-lg font-extrabold text-[#F2F7FF] truncate">
              Table {tableNumber} Audit Log
            </h3>
            <p className="text-xs text-[#BDD0E2]">Last 25 Recorded Table Events</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => loadAudit()}
            aria-label="Refresh Audit Log"
            className="p-2"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => onClose?.()}
            aria-label="Close Table Audit Log"
            className="p-2"
          >
            <X className="w-4 h-4" />
          </SatinButton>
        </div>
      </div>

      {errorText && (
        <div role="alert" className="mb-3 p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444] text-xs font-bold text-[#FCA5A5] space-y-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-[#EF4444]" aria-hidden="true" />
            <span>{errorText}</span>
          </div>
          {needsPin && typeof onRequirePin === 'function' && (
            <SatinButton
              variant="primary"
              size="sm"
              onClick={() => {
                onClose?.();
                onRequirePin();
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-bold"
            >
              <Lock className="w-3.5 h-3.5" aria-hidden="true" /> Enter Staff PIN
            </SatinButton>
          )}
        </div>
      )}

      {loading ? (
        <div className="py-10 text-center">
          <Loader2 className="w-7 h-7 animate-spin text-[#F2F7FF] mx-auto mb-2" />
          <p className="text-xs font-semibold text-[#BDD0E2]">Loading Table Audit Events...</p>
        </div>
      ) : events.length === 0 && !errorText ? (
        <div className="py-10 text-center">
          <p className="text-sm font-bold text-[#F2F7FF]">No Recent Audit Events</p>
          <p className="text-xs text-[#BDD0E2] mt-1">Table {tableNumber} Has No Logged Actions Yet.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {events.map((ev, idx) => (
            <div
              key={ev.id || `${ev.created_at || idx}-${idx}`}
              className="p-3 rounded-xl bg-[#040D18] border border-[#445E77] space-y-1"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                    {formatKindLabel(ev.kind, ev.action)}
                  </span>
                  {ev.status && (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#BDD0E2]">
                      {formatKindLabel(ev.status)}
                    </span>
                  )}
                </div>
                <span className="text-[11px] font-mono text-[#9FB3C8] inline-flex items-center gap-1">
                  <Clock className="w-3 h-3" aria-hidden="true" />
                  {formatEventTime(ev.created_at)}
                </span>
              </div>
              <p className="text-sm font-bold text-[#F2F7FF] leading-snug">
                {ev.summary || formatKindLabel(ev.action, ev.kind)}
              </p>
              <p className="text-[11px] text-[#BDD0E2]">
                Actor: {ev.actor_name || 'System'}
              </p>
            </div>
          ))}
        </div>
      )}
    </SatinDialog>
  );
}
