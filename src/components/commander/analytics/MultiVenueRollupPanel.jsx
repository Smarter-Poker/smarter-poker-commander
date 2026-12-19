/**
 * Multi-Venue / Charity Operator Roll-Up Panel
 * Lazy-loaded inside /commander/analytics via next/dynamic({ ssr: false }).
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import CommanderMetricCard from '../shared/CommanderMetricCard';
import {
  Building2, RefreshCw, Loader2,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';

export default function MultiVenueRollupPanel() {
  const [rollup, setRollup] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const reqSeqRef = useRef(0);

  const loadRollup = useCallback(async (signal = undefined) => {
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const seq = ++reqSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await commanderFetch(
        '/api/commander/analytics/multi-venue-rollup',
        validSignal ? { signal: validSignal } : {}
      );
      const json = await readJson(res);
      if (!isCurrent()) return;
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || 'Failed To Load Multi-Venue Roll-Up');
        return;
      }
      setRollup(apiData(json));
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
      setError('Connection Error Loading Multi-Venue Roll-Up');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadRollup(controller.signal);
    return () => controller.abort();
  }, [loadRollup]);

  const totals = rollup?.totals || {
    venue_count: 0,
    open_tables: 0,
    active_waitlist: 0,
    shift_dealer_downs: 0,
    recent_payouts_total: 0,
    w2g_pending_flags: 0,
    ctr_flags: 0,
  };
  const venues = Array.isArray(rollup?.venues) ? rollup.venues : [];
  const unavailable = Array.isArray(rollup?.unavailable) ? rollup.unavailable : [];
  const truncated = Array.isArray(rollup?.truncated) ? rollup.truncated : [];
  const missing = (source) => unavailable.includes(source);
  const shown = (source, value) => (missing(source) ? 'Unavailable' : value);
  // A compliance count needs both the cashier and the tax read.
  const flagsMissing = missing('cash') || missing('tax');
  const notice = [
    unavailable.length > 0 ? 'Some Figures Could Not Be Read And Are Marked Unavailable.' : '',
    truncated.length > 0 ? 'Some Totals Reached The Row Limit And May Be Understated.' : '',
  ].filter(Boolean).join(' ');

  return (
    <section className="cmd-panel p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#1054AE]/15 flex items-center justify-center">
            <Building2 className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-base font-bold text-white">Multi-Venue Operator Roll-Up</h2>
            <p className="text-xs text-[#BDD0E2]">
              Live Tables, Waitlists, Dealer Downs, Payouts, And W-2G / CTR Compliance Across Rooms
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => loadRollup()}
          disabled={loading}
          className="px-3.5 py-2 rounded-xl bg-[#132A42] hover:bg-[#1054AE]/30 border border-[#445E77] text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5 disabled:opacity-50"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Refresh Roll-Up
        </button>
      </div>

      {error && (
        <div className="rounded-xl px-3.5 py-2.5 bg-[#2A0A0A] border border-[#EF4444]/40 text-xs font-semibold text-[#EF4444]">
          {error}
        </div>
      )}

      {rollup && notice && (
        <p role="status" className="rounded-xl px-3.5 py-2.5 bg-[#0A1829] border border-[#1054AE]/40 text-xs text-[#BDD0E2]">{notice}</p>
      )}

      {rollup && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <CommanderMetricCard className="p-3 text-xl" labelFirst label="Open Tables" value={shown('tables', totals.open_tables)} />
          <CommanderMetricCard className="p-3 text-xl" labelFirst label="Active Waitlist" value={shown('waitlist', totals.active_waitlist)} />
          <CommanderMetricCard className="p-3 text-xl" labelFirst label="Shift Dealer Downs" value={shown('dealer_downs', totals.shift_dealer_downs)} />
          <CommanderMetricCard className="p-3 text-xl" labelFirst label="24h Payouts" value={shown('cash', `$${Math.round(totals.recent_payouts_total || 0).toLocaleString()}`)} />
          <CommanderMetricCard
            className="p-3 text-xl"
            labelFirst
            label="W-2G / CTR Flags"
            value={flagsMissing ? 'Unavailable' : (totals.w2g_pending_flags || 0) + (totals.ctr_flags || 0)}
          />
        </div>
      )}

      {rollup && venues.length > 0 && (
        <div className="cmd-satin-table overflow-x-auto" tabIndex={0} role="group" aria-label="Venue Comparison">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#2A4560] text-[#9FB3C8]">
                <th className="py-2 pr-3 font-semibold">Venue</th>
                <th className="py-2 px-3 font-semibold">Open Tables</th>
                <th className="py-2 px-3 font-semibold">Waitlist</th>
                <th className="py-2 px-3 font-semibold">Dealer Downs</th>
                <th className="py-2 px-3 font-semibold">24h Payouts</th>
                <th className="py-2 pl-3 font-semibold">Compliance Flags</th>
              </tr>
            </thead>
            <tbody>
              {venues.map((v) => {
                const flags = (v.w2g_pending_flags || 0) + (v.ctr_flags || 0);
                return (
                  <tr key={v.venue_id} className="border-b border-[#2A4560]/50 text-[#F2F7FF]">
                    <td className="py-2.5 pr-3 font-semibold">
                      {v.name}
                      {v.city ? (
                        <span className="ml-1.5 text-xs font-normal text-[#9FB3C8]">
                          ({v.city}{v.state ? `, ${v.state}` : ''})
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2.5 px-3">{shown('tables', `${v.open_tables} / ${v.total_tables}`)}</td>
                    <td className="py-2.5 px-3">{shown('waitlist', v.active_waitlist)}</td>
                    <td className="py-2.5 px-3">{shown('dealer_downs', v.shift_dealer_downs)}</td>
                    <td className="py-2.5 px-3">{shown('cash', `$${Math.round(v.recent_payouts_total || 0).toLocaleString()}`)}</td>
                    <td className="py-2.5 pl-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                          flags > 0
                            ? 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
                            : flagsMissing
                              ? 'bg-[#132A42] text-[#BDD0E2] border border-[#445E77]'
                              : 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40'
                        }`}
                      >
                        {flags > 0 ? `${flags} Pending` : flagsMissing ? 'Unavailable' : 'Clear'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
