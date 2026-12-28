/**
 * ServiceRequestsDispatchPanel
 *
 * Bridges Table Tablet player service requests (`commander_service_requests`:
 * Chip Runner, Cocktail/Food, Deck Change, Brush, Floor) directly into the
 * Floor Calls command screen with live SLA timers and Acknowledge / Complete actions.
 */
import { useState, useEffect, useCallback } from 'react';
import { Bell, CheckCircle2, Clock, RefreshCw, Utensils, Coins, Layers, Sparkles, ArrowRightLeft } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { extractServiceRequestRerouteBadge } from '../../../lib/commander/serviceRequestReroute';

const TYPE_META = {
  chips: { label: 'Chip Runner', icon: Coins, color: '#F2F7FF' },
  chip_runner: { label: 'Chip Runner', icon: Coins, color: '#F2F7FF' },
  drink: { label: 'Drink Service', icon: Utensils, color: '#F2F7FF' },
  food: { label: 'Food Service', icon: Utensils, color: '#F2F7FF' },
  deck: { label: 'Deck Change', icon: Layers, color: '#F2F7FF' },
  deck_change: { label: 'Deck Change', icon: Layers, color: '#F2F7FF' },
  brush: { label: 'Brush / Wash', icon: Sparkles, color: '#F2F7FF' },
};

function formatElapsed(createdAt, nowMs) {
  const ts = createdAt ? new Date(createdAt).getTime() : NaN;
  if (!Number.isFinite(ts)) return '0m';
  const mins = Math.max(0, Math.floor((nowMs - ts) / 60000));
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
}

export default function ServiceRequestsDispatchPanel({ venueId }) {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');
  const [nowMs, setNowMs] = useState(null);

  const load = useCallback(async () => {
    try {
      const q = venueId ? `?venue_id=${encodeURIComponent(venueId)}&status=pending,acknowledged,in_progress` : '?status=pending,acknowledged,in_progress';
      const res = await commanderFetch(`/api/commander/services${q}`);
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const payload = apiData(json);
        const list = Array.isArray(payload?.requests)
          ? payload.requests
          : asArray(payload);
        setRequests(list.filter((r) => !['completed', 'cancelled'].includes(String(r.status || '').toLowerCase())));
        setError('');
      } else {
        setError(json?.error?.message || 'Unable To Load Table Service Queue');
      }
    } catch {
      setError('Unable To Load Table Service Queue');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    setNowMs(Date.now());
    load();
    const poll = setInterval(load, 15000);
    const tick = setInterval(() => setNowMs(Date.now()), 30000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  const updateStatus = async (id, nextStatus) => {
    setBusyId(id);
    try {
      const res = await commanderFetch(`/api/commander/services/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      await load();
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        setError(json?.error?.message || 'Could Not Update Service Request');
      }
    } catch {
      setError('Connection Lost. Refresh To Check The Request.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      aria-label="Table Service Requests Dispatch"
      className="rounded-xl border border-[#445E77] bg-[#0A1829] p-4 mb-4"
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-[#F2F7FF]" />
          <h2 className="text-sm font-bold text-[#F2F7FF] uppercase tracking-wider">
            Table Service Requests
          </h2>
          <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-[#1054AE]/20 text-[#F2F7FF]">
            {loading ? 'Loading' : error ? 'Check Queue' : `${requests.length} Open`}
          </span>
        </div>
        <button
          type="button"
          onClick={load}
          className="min-h-11 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-xs font-medium text-[#F2F7FF]"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {error && (
        <p className="text-xs text-[#EF4444] mb-2">{error}</p>
      )}

      {loading ? (
        <p className="text-xs text-[#BDD0E2]">Loading Table Service Queue...</p>
      ) : error && requests.length === 0 ? null : requests.length === 0 ? (
        <p className="text-xs text-[#BDD0E2]">
          No Open Chip-Runner, Food, Drink, Or Deck-Change Requests From Table Tablets.
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {requests.map((req) => {
            const key = String(req.request_type || '').toLowerCase();
            const meta = TYPE_META[key] || { label: req.request_type || 'Service', icon: Bell, color: '#F2F7FF' };
            const Icon = meta.icon;
            const status = String(req.status || 'pending').toLowerCase();
            const createdMs = req.created_at ? new Date(req.created_at).getTime() : NaN;
            const overdue = Number.isFinite(createdMs) && (nowMs - createdMs) > 8 * 60000;
            const rerouteBadge = extractServiceRequestRerouteBadge(req);
            const isUnseated = req.details?.unseated === true;

            return (
              <div
                key={req.id}
                className={`rounded-lg border p-3 bg-[#040D18] flex flex-col justify-between gap-2 ${
                  overdue ? 'border-[#EF4444]/60' : 'border-[#445E77]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-7 h-7 rounded-md flex items-center justify-center shrink-0"
                      style={{ backgroundColor: `${meta.color}22`, color: meta.color }}
                    >
                      <Icon className="w-4 h-4" />
                    </span>
                    <div>
                      <div className="text-sm font-semibold text-[#F2F7FF]">{meta.label}</div>
                      <div className="text-xs text-[#BDD0E2]">
                        {isUnseated
                          ? 'Unseated (Table Broke)'
                          : req.details?.table_number
                            ? `Table ${req.details.table_number}`
                            : 'Active Table'}
                        {!isUnseated && req.details?.seat_number ? ` • Seat ${req.details.seat_number}` : ''}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-mono px-1.5 py-0.5 rounded ${
                      overdue ? 'bg-[#EF4444]/20 text-[#EF4444]' : 'bg-[#132A42] text-[#BDD0E2]'
                    }`}
                  >
                    <Clock className="w-3 h-3" />
                    {formatElapsed(req.created_at, nowMs)}
                  </span>
                </div>

                {rerouteBadge && (
                  <div
                    data-testid="service-request-rerouted-badge"
                    className="inline-flex items-center gap-1.5 self-start px-2 py-0.5 rounded-md border border-[#1054AE] bg-[#0C55C0]/25 text-xs font-semibold text-[#F2F7FF]"
                  >
                    <ArrowRightLeft className="w-3 h-3 text-[#BDD0E2] shrink-0" />
                    <span>{rerouteBadge}</span>
                  </div>
                )}

                {(req.notes || req.details?.notes) && (
                  <p className="text-xs text-[#BDD0E2] line-clamp-2">{req.notes || req.details?.notes}</p>
                )}

                <div className="flex items-center gap-2 pt-1">
                  {status === 'pending' && (
                    <button
                      type="button"
                      disabled={busyId === req.id}
                      onClick={() => updateStatus(req.id, 'acknowledged')}
                      className="flex-1 py-1.5 px-2 rounded-md text-xs font-semibold bg-[#0C55C0] hover:bg-[#166FE5] text-white disabled:opacity-50"
                    >
                      Acknowledge
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyId === req.id}
                    onClick={() => updateStatus(req.id, 'completed')}
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-xs font-semibold bg-[#0C55C0] hover:bg-[#285681] text-white disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Complete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
