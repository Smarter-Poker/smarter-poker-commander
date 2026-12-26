/**
 * CloseDayTokePoolCard
 *
 * End-of-night Dealer Toke Pool & Downs reconciliation card mounted inside
 * `/commander/close-day`, powered by `/api/commander/reports/close-day-toke-summary`.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { Coins, Download, RefreshCw } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { escapeCsvCell } from '../../../lib/commander/reportExport';

export default function CloseDayTokePoolCard({ venueId, date }) {
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const reqSeqRef = useRef(0);

  const load = useCallback(async (signal = undefined) => {
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    const seq = ++reqSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === reqSeqRef.current;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (venueId) params.set('venue_id', String(venueId));
      if (date) params.set('date', String(date));
      const res = await commanderFetch(
        `/api/commander/reports/close-day-toke-summary?${params.toString()}`,
        validSignal ? { signal: validSignal } : {}
      );
      const json = await readJson(res);
      if (!isCurrent()) return;
      if (res.ok && json?.success) {
        const payload = apiData(json);
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          setSummary(payload);
        } else {
          setSummary(null);
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError' || !isCurrent()) return;
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [venueId, date]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const dealers = asArray(summary?.dealers);
  const totalTokes = Number(summary?.total_tokes) || 0;
  const totalDowns = Number(summary?.total_downs) || 0;
  const perDownRate = Number(summary?.per_down_rate) || 0;
  const dealerCount = Number(summary?.dealer_count) || dealers.length;

  const exportCsv = () => {
    if (!summary || dealers.length === 0) return;
    const header = ['Dealer', 'Downs', 'Minutes', 'Hands Dealt', 'Tips Reported', 'Pooled Payout'];
    const rows = dealers.map((d) => [
      escapeCsvCell(d?.dealer_name || ''),
      escapeCsvCell(Number(d?.downs) || 0),
      escapeCsvCell(Number(d?.minutes) || 0),
      escapeCsvCell(Number(d?.hands_dealt) || 0),
      escapeCsvCell((Number(d?.tips_reported) || 0).toFixed(2)),
      escapeCsvCell((Number(d?.pooled_payout) || 0).toFixed(2)),
    ]);
    const csv = `\uFEFF${[header.map(escapeCsvCell).join(','), ...rows.map((r) => r.join(','))].join('\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `close-day-toke-pool-${summary.date || 'today'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      aria-label="Close-Day Dealer Toke Pool Reconciliation"
      className="rounded-xl border border-[#445E77] bg-[#0A1829] p-4 mt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <Coins className="w-4 h-4 text-[#F2F7FF]" />
          <h3 className="text-sm font-bold text-[#F2F7FF] uppercase tracking-wider">
            Dealer Toke Pool &amp; Downs Reconciliation
          </h3>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => load()}
            className="min-h-[44px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#132A42] hover:bg-[#1B3753] text-xs font-medium text-[#F2F7FF]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            disabled={!summary || dealers.length === 0}
            onClick={exportCsv}
            className="min-h-[44px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#166FE5] text-xs font-semibold text-white disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            Toke CSV
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-xs text-[#BDD0E2]">Calculating Dealer Toke Pool...</p>
      ) : !summary ? (
        <p className="text-xs text-[#BDD0E2]">No Dealer Rotation Records Available.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-3">
            <div className="rounded-lg bg-[#040D18] border border-[#445E77] p-3">
              <div className="text-[11px] text-[#BDD0E2] uppercase">Total Toke Pool</div>
              <div className="text-lg font-bold text-[#F2F7FF]">${totalTokes.toLocaleString()}</div>
            </div>
            <div className="rounded-lg bg-[#040D18] border border-[#445E77] p-3">
              <div className="text-[11px] text-[#BDD0E2] uppercase">Total Downs</div>
              <div className="text-lg font-bold text-[#F2F7FF]">{totalDowns}</div>
            </div>
            <div className="rounded-lg bg-[#040D18] border border-[#445E77] p-3">
              <div className="text-[11px] text-[#BDD0E2] uppercase">Per-Down Rate</div>
              <div className="text-lg font-bold text-[#F2F7FF]">${perDownRate.toFixed(2)}</div>
            </div>
            <div className="rounded-lg bg-[#040D18] border border-[#445E77] p-3">
              <div className="text-[11px] text-[#BDD0E2] uppercase">Active Dealers</div>
              <div className="text-lg font-bold text-[#F2F7FF]">{dealerCount}</div>
            </div>
          </div>

          {dealers.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#445E77] text-[#BDD0E2]">
                    <th className="py-1.5 pr-3">Dealer</th>
                    <th className="py-1.5 px-2 text-right">Downs</th>
                    <th className="py-1.5 px-2 text-right">Minutes</th>
                    <th className="py-1.5 px-2 text-right">Reported</th>
                    <th className="py-1.5 pl-2 text-right">Pooled Share</th>
                  </tr>
                </thead>
                <tbody>
                  {dealers.map((d, idx) => (
                    <tr key={d?.dealer_id || d?.dealer_name || idx} className="border-b border-[#445E77]/50 text-[#F2F7FF]">
                      <td className="py-1.5 pr-3 font-medium">{d?.dealer_name || 'Dealer'}</td>
                      <td className="py-1.5 px-2 text-right font-mono">{Number(d?.downs) || 0}</td>
                      <td className="py-1.5 px-2 text-right font-mono">{Number(d?.minutes) || 0}m</td>
                      <td className="py-1.5 px-2 text-right font-mono">${(Number(d?.tips_reported) || 0).toFixed(2)}</td>
                      <td className="py-1.5 pl-2 text-right font-mono font-bold text-[#F2F7FF]">
                        ${(Number(d?.pooled_payout) || 0).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
