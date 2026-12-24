/**
 * Room Intelligence Analytics Panel (Waitlist Abandonment, Seat Utilization, Table-Open Velocity)
 * Lazy-loaded inside /commander/analytics via next/dynamic({ ssr: false }).
 */
import CommanderMetricCard from '../shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Gauge, RefreshCw, Loader2,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';

export default function RoomIntelligencePanel({ venueId, days = 7 } = {}) {
  const [intel, setIntel] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const reqSeqRef = useRef(0);

  const loadIntel = useCallback(async (signal = undefined) => {
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const seq = ++reqSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === reqSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ days: String(days || 7) });
      if (venueId) qs.set('venue_id', String(venueId));
      const res = await commanderFetch(
        `/api/commander/analytics/room-intelligence?${qs.toString()}`,
        validSignal ? { signal: validSignal } : {}
      );
      const json = await readJson(res);
      if (!isCurrent()) return;
      if (res.ok && json?.success) {
        setIntel(apiData(json));
      } else {
        setError(json?.error?.message || 'Could Not Load Room Intelligence');
      }
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
      setError('Connection Error Loading Room Intelligence');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [venueId, days]);

  useEffect(() => {
    const controller = new AbortController();
    loadIntel(controller.signal);
    return () => controller.abort();
  }, [loadIntel]);

  return (
    <section className="cmd-panel overflow-hidden">
      <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#1054AE]/15 flex items-center justify-center">
            <Gauge className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">Room Intelligence</h2>
            <p className="text-xs text-[#BDD0E2]">
              Waitlist Abandonment, Live Seat Utilization &amp; Table-Open Velocity ({days}d)
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => loadIntel()}
          disabled={loading}
          className="min-h-11 px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Refresh
        </button>
      </div>

      {error && (
        <div className="m-4 p-3 rounded-xl bg-[#2A0A0A] border border-[#EF4444]/40 text-xs text-[#EF4444]">
          {error}
        </div>
      )}

      {!loading && intel && (
        <div className="p-4 grid sm:grid-cols-3 gap-4">
          <CommanderMetricCard
            className="p-3.5 text-xl"
            label="Waitlist Abandonment"
            value={(intel.waitlist?.total_resolved ?? 0) > 0 ? <>{intel.waitlist?.abandonment_rate_pct ?? 0}%</> : 'No Data'}
            labelFirst
            footer={<p className="text-xs text-[#BDD0E2] mt-1">{intel.waitlist?.seated_count ?? 0} Seated · {intel.waitlist?.abandoned_count ?? 0} Abandoned ({intel.waitlist?.conversion_rate_pct ?? 0}% Conv.)</p>}
          />

          <CommanderMetricCard
            className="p-3.5 text-xl"
            label="Active Seat Utilization"
            value={(intel.utilization?.active_seat_capacity ?? 0) > 0 ? <>{intel.utilization?.active_seat_utilization_pct ?? 0}%</> : 'No Open Tables'}
            labelFirst
            footer={<p className="text-xs text-[#BDD0E2] mt-1">{intel.utilization?.occupied_seats ?? 0} / {intel.utilization?.active_seat_capacity ?? 0} Active Seats ({intel.utilization?.active_tables ?? 0} Tables)</p>}
          />

          <CommanderMetricCard
            className="p-3.5 text-xl"
            label="Table-Open Velocity"
            value={<>{intel.velocity?.tables_opened_per_day ?? 0}/Day</>}
            labelFirst
            footer={<p className="text-xs text-[#BDD0E2] mt-1">{intel.velocity?.games_opened_in_period ?? 0} Games Opened In {intel.period_days ?? days} Days</p>}
          />
        </div>
      )}
    </section>
  );
}
