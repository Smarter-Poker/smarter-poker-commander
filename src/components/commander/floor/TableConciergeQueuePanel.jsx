/**
 * Live Table-Side QR Concierge Queue Panel
 *
 * #SMARTERDESIGN panel lazily loaded on Floor Calls and Table Tablet displays.
 * Displays active player QR requests (Table #, Seat #, Request Type, Note,
 * Est. Arrival ETA, Status) with 1-tap Acknowledge, Complete, and Cancel actions.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  QrCode,
  Coins,
  Gavel,
  UtensilsCrossed,
  ArrowLeftRight,
  Clock,
  Check,
  CheckCircle2,
  X,
  RefreshCw,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffSession } from '../../../lib/commander/clientAuth';
import { deviceCredentialFetch, getDeviceCredential } from '../../../lib/commander/deviceCredentialClient';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import {
  getConciergeRequestType,
  prioritizeConciergeQueue,
} from '../../../lib/commander/tableConcierge';
import useClientNow from '../../../hooks/useClientNow';

const TYPE_ICONS = {
  chip_runner: Coins,
  floor_ruling: Gavel,
  drink_food: UtensilsCrossed,
  table_change: ArrowLeftRight,
  seat_lock_15m: Clock,
};

function resolvePriorityBadge(priority) {
  if (Number(priority) <= 1) {
    return {
      label: 'Priority 1',
      bg: 'rgba(16, 84, 174, 0.14)',
      border: '#1054AE',
      color: '#F2F7FF',
    };
  }
  if (Number(priority) === 2) {
    return {
      label: 'Priority 2',
      bg: 'rgba(16, 84, 174, 0.16)',
      border: '#1054AE',
      color: '#F2F7FF',
    };
  }
  return {
    label: 'Priority 3',
    bg: '#132A42',
    border: '#445E77',
    color: '#BDD0E2',
  };
}

function resolveStatusBadge(status) {
  const normalized = String(status || 'pending').trim().toLowerCase();
  if (normalized === 'acknowledged') {
    return {
      label: 'Acknowledged',
      bg: 'rgba(16, 84, 174, 0.2)',
      border: '#1054AE',
      color: '#F2F7FF',
    };
  }
  return {
    label: 'Pending',
    bg: 'rgba(16, 84, 174, 0.14)',
    border: '#1054AE',
    color: '#F2F7FF',
  };
}

function formatWaitElapsed(createdAt, nowMs) {
  if (!createdAt || !nowMs) return '--';
  const parsed = Date.parse(String(createdAt));
  if (!Number.isFinite(parsed)) return '--';
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return `${mins}m ${secs < 10 ? '0' : ''}${secs}s`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

export default function TableConciergeQueuePanel({
  venueId = null,
  tableNumber = null,
  compact = false,
  title = 'QR Table Concierge',
  onClose = null,
  onNotify = null,
  onCountChange = null,
}) {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [busyId, setBusyId] = useState('');
  const [nowMs] = useClientNow({ asNumber: true, intervalMs: 1000 });

  const fetchQueue = useCallback(
    async (signal, { silent = false } = {}) => {
      if (!venueId) {
        setLoading(false);
        return;
      }
      if (!silent) setRefreshing(true);
      try {
        const params = new URLSearchParams({ venue_id: String(venueId) });
        if (tableNumber !== null && tableNumber !== undefined && String(tableNumber).trim() !== '') {
          params.set('table_number', String(tableNumber));
        }
        const headers = {};
        const staffSess = getStaffSession();
        if (staffSess) headers['x-staff-session'] = staffSess;

        const opts = {
          headers,
          ...(signal instanceof AbortSignal ? { signal } : {}),
        };
        const getFetcher = deviceCredentialFetch(venueId, tableNumber);
        const res = await getFetcher(`/api/commander/player/table-concierge?${params.toString()}`, opts);
        const json = await readJson(res);
        if (signal instanceof AbortSignal && signal.aborted) return;

        if (apiFailed(res, json)) {
          setErrorText(apiError(res, json, 'QR Table Concierge'));
          return;
        }
        const data = apiData(json);
        const prioritized = prioritizeConciergeQueue(asArray(data.requests));
        setRequests(prioritized);
        setErrorText('');
        if (typeof onCountChange === 'function') {
          onCountChange(prioritized.length);
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
        setErrorText('Could Not Load QR Table Concierge');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [venueId, tableNumber, onCountChange]
  );

  useCommanderSync(
    venueId ? String(venueId) : '',
    () => fetchQueue(null, { silent: true }),
    { entities: ['floor_calls', 'tables'] }
  );

  useEffect(() => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    fetchQueue(ctrl.signal, { silent: true });
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchQueue(ctrl.signal, { silent: true });
    }, 15000);
    return () => {
      ctrl.abort();
      clearInterval(poll);
    };
  }, [venueId, fetchQueue]);

  const handleUpdateStatus = async (item, nextStatus) => {
    if (!item?.id || !venueId || busyId) return;
    setBusyId(item.id);
    setErrorText('');
    try {
      const payload = {
        venue_id: Number(venueId),
        request_id: item.id,
        status: nextStatus,
      };
      const reqOpts = {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      };

      const hasDeviceCred = Boolean(getDeviceCredential(venueId, tableNumber));
      const res = hasDeviceCred
        ? await deviceCredentialFetch(venueId, tableNumber, commanderFetch)('/api/commander/player/table-concierge', reqOpts)
        : await commanderFetch('/api/commander/player/table-concierge', reqOpts);

      const json = await readJson(res);
      if (res.status === 401 || res.status === 403) {
        const msg = 'Staff Sign-In Required To Update Concierge Requests';
        setErrorText(msg);
        if (typeof onNotify === 'function') onNotify({ type: 'error', text: msg });
        return;
      }
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Concierge Update');
        setErrorText(msg);
        if (typeof onNotify === 'function') onNotify({ type: 'error', text: msg });
        return;
      }

      const statusLabels = {
        acknowledged: 'Concierge Request Acknowledged',
        completed: 'Concierge Request Completed',
        cancelled: 'Concierge Request Cancelled',
      };
      const label = statusLabels[nextStatus] || 'Concierge Request Updated';
      if (typeof onNotify === 'function') {
        onNotify({ type: 'success', text: `Table ${item.table_number}: ${label}` });
      }
      broadcastChange('floor_calls');
      await fetchQueue(null, { silent: true });
    } catch {
      const msg = 'Connection Error. Please Try Again.';
      setErrorText(msg);
      if (typeof onNotify === 'function') onNotify({ type: 'error', text: msg });
    } finally {
      setBusyId('');
    }
  };

  const orderedRequests = useMemo(
    () => prioritizeConciergeQueue(requests),
    [requests]
  );

  return (
    <section
      aria-label={title}
      style={{
        background: '#0A1829',
        border: '1px solid #445E77',
        borderRadius: 14,
        overflow: 'hidden',
        color: '#F2F7FF',
      }}
    >
      {/* Header Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: compact ? '10px 14px' : '12px 16px',
          background: '#0D192E',
          borderBottom: '1px solid #445E77',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <div
            style={{
              width: 32,
              height: 32,
              borderRadius: 9,
              background: 'rgba(16, 84, 174, 0.14)',
              border: '1px solid #1054AE',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <QrCode size={17} color="#F2F7FF" aria-hidden="true" />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h2
                style={{
                  margin: 0,
                  fontSize: compact ? 14 : 15,
                  fontWeight: 800,
                  color: '#FFFFFF',
                }}
              >
                {title}
              </h2>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: orderedRequests.length > 0 ? 'rgba(16, 84, 174, 0.18)' : '#132A42',
                  border: `1px solid ${orderedRequests.length > 0 ? '#1054AE' : '#445E77'}`,
                  color: orderedRequests.length > 0 ? '#F2F7FF' : '#BDD0E2',
                }}
              >
                {orderedRequests.length} Active
              </span>
              {tableNumber ? (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: '#132A42',
                    border: '1px solid #445E77',
                    color: '#F2F7FF',
                  }}
                >
                  Table {tableNumber}
                </span>
              ) : null}
            </div>
            {!compact && (
              <p style={{ margin: '2px 0 0', fontSize: 12, color: '#BDD0E2' }}>
                Live Player Table-Side Service Requests Ordered By Priority
              </p>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            onClick={() => fetchQueue(null, { silent: false })}
            disabled={refreshing}
            aria-label="Refresh QR Table Concierge"
            style={{
              height: 36,
              padding: '0 10px',
              borderRadius: 9,
              background: '#132A42',
              border: '1px solid #445E77',
              color: '#F2F7FF',
              fontSize: 12,
              fontWeight: 700,
              cursor: refreshing ? 'wait' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            {refreshing ? <Loader2 size={14} /> : <RefreshCw size={14} />}
            Refresh
          </button>
          {typeof onClose === 'function' && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close QR Table Concierge"
              style={{
                width: 36,
                height: 36,
                borderRadius: 9,
                background: '#132A42',
                border: '1px solid #445E77',
                color: '#BDD0E2',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Inline Error Banner */}
      {errorText && (
        <div
          role="alert"
          style={{
            padding: '8px 14px',
            background: '#040D18',
            borderBottom: '1px solid #445E77',
            color: '#F2F7FF',
            fontSize: 12,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <AlertTriangle size={14} color="#F2F7FF" aria-hidden="true" />
          <span>{errorText}</span>
        </div>
      )}

      {/* Body */}
      <div style={{ padding: compact ? '10px 12px' : '12px 16px' }}>
        {loading ? (
          <div
            style={{
              padding: '22px 0',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              color: '#BDD0E2',
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            <Loader2 size={16} color="#F2F7FF" />
            <span>Loading QR Table Concierge...</span>
          </div>
        ) : orderedRequests.length === 0 ? (
          <div
            style={{
              padding: compact ? '14px 8px' : '18px 12px',
              textAlign: 'center',
              background: '#040D18',
              border: '1px solid #132A42',
              borderRadius: 10,
            }}
          >
            <p style={{ margin: 0, fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
              No Active QR Concierge Requests
            </p>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: '#7F97B0' }}>
              Player Table-Side Requests Appear Here Automatically
            </p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {orderedRequests.map((item) => {
              const typeMeta = getConciergeRequestType(item.request_type);
              const TypeIcon = TYPE_ICONS[item.request_type] || QrCode;
              const prioBadge = resolvePriorityBadge(item.priority ?? typeMeta?.priority ?? 2);
              const statusBadge = resolveStatusBadge(item.status);
              const isBusy = busyId === item.id;
              const isPending = String(item.status || '').toLowerCase() === 'pending';

              return (
                <div
                  key={item.id}
                  style={{
                    background: '#040D18',
                    border: `1px solid ${isPending ? '#1054AE' : '#445E77'}`,
                    borderRadius: 12,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      padding: compact ? '10px 12px' : '12px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    {/* Top Metadata Row: Table #, Seat #, Request Type, Status, ETA */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontSize: 14,
                            fontWeight: 800,
                            color: '#FFFFFF',
                            background: '#0C55C0',
                            padding: '3px 9px',
                            borderRadius: 8,
                          }}
                        >
                          Table {item.table_number}
                        </span>
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 700,
                            color: '#F2F7FF',
                            background: '#132A42',
                            border: '1px solid #445E77',
                            padding: '3px 8px',
                            borderRadius: 8,
                          }}
                        >
                          {item.seat_number ? `Seat ${item.seat_number}` : 'Table-Wide'}
                        </span>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            fontSize: 12,
                            fontWeight: 700,
                            color: '#F2F7FF',
                            background: '#0D192E',
                            border: '1px solid #445E77',
                            padding: '3px 9px',
                            borderRadius: 8,
                          }}
                        >
                          <TypeIcon size={13} color="#F2F7FF" aria-hidden="true" />
                          {item.label || typeMeta?.label || 'Floor Assistance'}
                        </span>
                        {Number(item.amount_usd) > 0 && (
                          <span
                            style={{
                              fontSize: 12,
                              fontWeight: 800,
                              color: '#F2F7FF',
                              background: 'rgba(16, 84, 174, 0.14)',
                              border: '1px solid #1054AE',
                              padding: '3px 8px',
                              borderRadius: 8,
                            }}
                          >
                            ${Number(item.amount_usd).toLocaleString()}
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            padding: '3px 8px',
                            borderRadius: 999,
                            background: prioBadge.bg,
                            border: `1px solid ${prioBadge.border}`,
                            color: prioBadge.color,
                          }}
                        >
                          {prioBadge.label}
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            padding: '3px 8px',
                            borderRadius: 999,
                            background: statusBadge.bg,
                            border: `1px solid ${statusBadge.border}`,
                            color: statusBadge.color,
                          }}
                        >
                          {statusBadge.label}
                        </span>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: 11,
                            fontWeight: 800,
                            padding: '3px 8px',
                            borderRadius: 999,
                            background: '#132A42',
                            border: '1px solid #1054AE',
                            color: '#F2F7FF',
                          }}
                        >
                          <Clock size={11} aria-hidden="true" />
                          ETA: {item.eta_minutes || 4} Min
                        </span>
                      </div>
                    </div>

                    {/* Note + Elapsed Row */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        flexWrap: 'wrap',
                      }}
                    >
                      <p
                        style={{
                          margin: 0,
                          fontSize: 13,
                          color: item.note ? '#F2F7FF' : '#7F97B0',
                          lineHeight: 1.4,
                        }}
                      >
                        {item.note ? `Note: ${item.note}` : 'No Additional Note Provided'}
                      </p>
                      <span style={{ fontSize: 12, fontWeight: 700, color: '#BDD0E2' }}>
                        Waiting {formatWaitElapsed(item.created_at, nowMs)}
                      </span>
                    </div>
                  </div>

                  {/* 1-Tap Staff Action Row */}
                  <div
                    style={{
                      display: 'flex',
                      borderTop: '1px solid #132A42',
                      background: '#0A1829',
                    }}
                  >
                    {isPending && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleUpdateStatus(item, 'acknowledged')}
                        style={{
                          flex: 1,
                          minHeight: 40,
                          padding: '8px 10px',
                          background: 'transparent',
                          border: 'none',
                          borderRight: '1px solid #132A42',
                          color: '#F2F7FF',
                          fontSize: 13,
                          fontWeight: 700,
                          cursor: isBusy ? 'wait' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                        }}
                      >
                        {isBusy ? <Loader2 size={14} /> : <Check size={14} />}
                        Acknowledge
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleUpdateStatus(item, 'completed')}
                      style={{
                        flex: 1,
                        minHeight: 40,
                        padding: '8px 10px',
                        background: 'rgba(16, 84, 174, 0.12)',
                        border: 'none',
                        borderRight: '1px solid #132A42',
                        color: '#F2F7FF',
                        fontSize: 13,
                        fontWeight: 700,
                        cursor: isBusy ? 'wait' : 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 6,
                      }}
                    >
                      {isBusy ? <Loader2 size={14} /> : <CheckCircle2 size={14} />}
                      Complete
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleUpdateStatus(item, 'cancelled')}
                      aria-label={`Cancel Table ${item.table_number} Request`}
                      style={{
                        minHeight: 40,
                        padding: '8px 12px',
                        background: 'transparent',
                        border: 'none',
                        color: '#BDD0E2',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: isBusy ? 'wait' : 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 4,
                      }}
                    >
                      <X size={14} />
                      Cancel
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
