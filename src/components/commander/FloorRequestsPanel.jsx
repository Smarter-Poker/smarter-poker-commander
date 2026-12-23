/**
 * Floor Dispatch Requests Panel (Chip Runner / Food & Drink / Seat Change / Table Transfer)
 * Lazy-loaded inside /commander/floor-calls via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback } from 'react';
import {
  Coins, Utensils, ArrowLeftRight, Repeat, Plus, CheckCircle2, ArrowRight, Loader2, RefreshCw,
} from 'lucide-react';
import { commanderFetch } from '../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../lib/commander/apiShape';

const REQUEST_TYPES = [
  { key: 'chip_runner', label: 'Chip Runner', icon: Coins, color: '#F2F7FF' },
  { key: 'food_drink', label: 'Food & Drink', icon: Utensils, color: '#F2F7FF' },
  { key: 'seat_change', label: 'Seat Change', icon: ArrowLeftRight, color: '#F2F7FF' },
  { key: 'table_transfer', label: 'Table Transfer', icon: Repeat, color: '#F2F7FF' },
];

export default function FloorRequestsPanel({ onNotify } = {}) {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [requestType, setRequestType] = useState('chip_runner');
  const [tableNumber, setTableNumber] = useState('');
  const [seatNumber, setSeatNumber] = useState('');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const fetchRequests = useCallback(async () => {
    setLoading(true);
    try {
      const res = await commanderFetch('/api/commander/floor/requests');
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        setRequests(asArray(apiData(json).requests));
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRequests();
  }, [fetchRequests]);

  const handleDispatch = async (e) => {
    e.preventDefault();
    const tbl = parseInt(tableNumber, 10);
    if (!Number.isInteger(tbl) || tbl <= 0) return;
    setSubmitting(true);
    try {
      const res = await commanderFetch('/api/commander/floor/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          request_type: requestType,
          table_number: tbl,
          seat_number: seatNumber ? parseInt(seatNumber, 10) : undefined,
          details: details.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        onNotify?.({ type: 'error', text: json?.error?.message || 'Could Not Dispatch Floor Request' });
        return;
      }
      setTableNumber('');
      setSeatNumber('');
      setDetails('');
      onNotify?.({ type: 'success', text: json.message || 'Floor Request Dispatched' });
      await fetchRequests();
    } catch {
      onNotify?.({ type: 'error', text: 'Connection Error Dispatching Request' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (reqItem, nextStatus) => {
    setBusyId(reqItem.id);
    try {
      const res = await commanderFetch('/api/commander/floor/requests', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: reqItem.id, status: nextStatus }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        onNotify?.({ type: 'success', text: `Table ${reqItem.table_number} Request Marked ${nextStatus.replace(/_/g, ' ')}` });
        await fetchRequests();
      } else {
        onNotify?.({ type: 'error', text: json?.error?.message || 'Could Not Update Floor Request' });
        if (res.status === 409) await fetchRequests();
      }
    } catch {
      onNotify?.({ type: 'error', text: 'Connection Error Updating Floor Request' });
    } finally {
      setBusyId('');
    }
  };

  return (
    <section
      style={{
        background: '#0A1829',
        border: '1px solid #2A4560',
        borderRadius: 14,
        padding: 14,
        marginBottom: 14,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: '#F2F7FF' }}>
            Floor Dispatch Queue
          </h3>
          <p style={{ margin: '2px 0 0', fontSize: 12, color: '#9FB3C8' }}>
            Chip Runners, Food &amp; Drink, Seat Changes &amp; Table Transfers
          </p>
        </div>
        <button
          type="button"
          onClick={fetchRequests}
          disabled={loading}
          aria-label="Refresh Floor Requests"
          style={{
            background: '#132A42',
            border: '1px solid #2A4560',
            borderRadius: 8,
            color: '#F2F7FF',
            padding: '6px 10px',
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {/* Quick Dispatch Bar */}
      <form onSubmit={handleDispatch} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, width: '100%' }}>
          {REQUEST_TYPES.map((t) => {
            const Icon = t.icon;
            const active = requestType === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setRequestType(t.key)}
                style={{
                  flex: '1 1 110px',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: active ? `1px solid ${t.color}` : '1px solid #2A4560',
                  background: active ? '#132A42' : '#040D18',
                  color: active ? '#F2F7FF' : '#9FB3C8',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
              >
                <Icon size={14} color={t.color} /> {t.label}
              </button>
            );
          })}
        </div>

        <input
          type="number"
          min={1}
          max={500}
          value={tableNumber}
          onChange={(e) => setTableNumber(e.target.value)}
          placeholder="Table #"
          required
          style={{
            width: 88,
            padding: '8px 10px',
            borderRadius: 8,
            background: '#040D18',
            border: '1px solid #2A4560',
            color: '#F2F7FF',
            fontSize: 13,
          }}
        />
        <input
          type="number"
          min={1}
          max={10}
          value={seatNumber}
          onChange={(e) => setSeatNumber(e.target.value)}
          placeholder="Seat #"
          style={{
            width: 80,
            padding: '8px 10px',
            borderRadius: 8,
            background: '#040D18',
            border: '1px solid #2A4560',
            color: '#F2F7FF',
            fontSize: 13,
          }}
        />
        <input
          type="text"
          value={details}
          onChange={(e) => setDetails(e.target.value)}
          aria-label="Request Details"
          placeholder="Details, E.g. Move To Table 4"
          style={{
            flex: '1 1 180px',
            padding: '8px 10px',
            borderRadius: 8,
            background: '#040D18',
            border: '1px solid #2A4560',
            color: '#F2F7FF',
            fontSize: 13,
          }}
        />
        <button
          type="submit"
          disabled={submitting}
          style={{
            padding: '8px 14px',
            borderRadius: 8,
            background: '#0C55C0',
            border: '1px solid #1054AE',
            color: '#F2F7FF',
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          {submitting ? <Loader2 size={14} /> : <Plus size={14} />} Dispatch
        </button>
      </form>

      {/* Active Requests */}
      {loading ? (
        <div style={{ padding: 12, color: '#9FB3C8', fontSize: 12 }}>Loading Floor Dispatch Queue...</div>
      ) : requests.length === 0 ? (
        <div style={{ padding: '8px 4px', color: '#9FB3C8', fontSize: 12 }}>
          No Active Runner, F&amp;B, Or Seat Change Requests
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {requests.map((item) => (
            <div
              key={item.id}
              style={{
                background: '#040D18',
                border: '1px solid #2A4560',
                borderRadius: 10,
                padding: '10px 12px',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>
                  Table {item.table_number} · {item.request_label}
                </div>
                {item.details && (
                  <div style={{ fontSize: 12, color: '#BDD0E2', marginTop: 2 }}>{item.details}</div>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {item.status === 'pending' && (
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => handleStatusChange(item, 'en_route')}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 8,
                      background: '#132A42',
                      border: '1px solid #1054AE',
                      color: '#F2F7FF',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <ArrowRight size={13} /> En Route
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyId === item.id}
                  onClick={() => handleStatusChange(item, 'resolved')}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: '#0C55C0',
                    border: 'none',
                    color: '#FFFFFF',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <CheckCircle2 size={13} /> Complete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
