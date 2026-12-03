/**
 * Room Intelligence Analytics Panel (Waitlist Abandonment, Seat Utilization, Table-Open Velocity)
 * Lazy-loaded inside /commander/analytics via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback } from 'react';
import { Gauge, TrendingUp, Users, Zap, RefreshCw, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';

export default function RoomIntelligencePanel({ venueId, days = 7 } = {}) {
  const [intel, setIntel] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadIntel = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ days: String(days || 7) });
      if (venueId) qs.set('venue_id', String(venueId));
      const res = await commanderFetch(`/api/commander/analytics/room-intelligence?${qs.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.success) {
        setIntel(apiData(json));
      } else {
        setError(json?.error?.message || 'Could Not Load Room Intelligence');
      }
    } catch {
      setError('Connection Error Loading Room Intelligence');
    } finally {
      setLoading(false);
    }
  }, [venueId, days]);

  useEffect(() => {
    loadIntel();
  }, [loadIntel]);

  return (
    <section className="cmd-panel overflow-hidden">
      <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-[#1981EC]/15 flex items-center justify-center">
            <Gauge className="w-5 h-5 text-[#86DAFF]" />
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
          onClick={loadIntel}
          disabled={loading}
          className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#86DAFF] inline-flex items-center gap-1.5"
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
          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-[#9FB3C8]">Waitlist Abandonment</span>
              <TrendingUp className="w-4 h-4 text-[#22D3EE]" />
            </div>
            <p className="text-2xl font-bold text-white">
              {intel.waitlist?.abandonment_rate_pct ?? 0}%
            </p>
            <p className="text-xs text-[#BDD0E2] mt-1">
              {intel.waitlist?.seated_count ?? 0} Seated · {intel.waitlist?.abandoned_count ?? 0} Abandoned ({intel.waitlist?.conversion_rate_pct ?? 0}% Conv.)
            </p>
          </div>

          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-[#9FB3C8]">Active Seat Utilization</span>
              <Users className="w-4 h-4 text-[#31A24C]" />
            </div>
            <p className="text-2xl font-bold text-white">
              {intel.utilization?.active_seat_utilization_pct ?? 0}%
            </p>
            <p className="text-xs text-[#BDD0E2] mt-1">
              {intel.utilization?.occupied_seats ?? 0} / {intel.utilization?.active_seat_capacity ?? 0} Active Seats ({intel.utilization?.active_tables ?? 0} Tables)
            </p>
          </div>

          <div className="rounded-xl bg-[#040D18] border border-[#2A4560] p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-[#9FB3C8]">Table-Open Velocity</span>
              <Zap className="w-4 h-4 text-[#86DAFF]" />
            </div>
            <p className="text-2xl font-bold text-white">
              {intel.velocity?.tables_opened_per_day ?? 0}/Day
            </p>
            <p className="text-xs text-[#BDD0E2] mt-1">
              Avg {intel.velocity?.avg_minutes_to_open ?? 0}m To Launch ({intel.velocity?.games_opened_in_period ?? 0} Games)
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
