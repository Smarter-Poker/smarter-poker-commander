/**
 * Cage Exceptions (2026-12-22), manager read inside Daily Summary
 * (/commander/reports/daily-summary).
 *
 * GET /api/commander/cashier/exception-watch?venue_id&date: per member of
 * staff, the day's voids, voids of their own sales, reversed buy-ins, refunds,
 * quick voids, voids after the day ended and manual cash-outs that stand well
 * above that person's own previous 28 business days
 * (src/lib/commander/cageExceptionWatch.js). Each flag says why and opens the
 * transactions behind it. A failed read shows an error with Retry, never
 * "No Cage Exceptions".
 */
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, ShieldAlert } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';

export const METRIC_LABELS = Object.freeze({
  voids: 'Voids',
  own_voids: 'Voids Of Own Transactions',
  buy_in_voids: 'Buy-Ins Voided',
  refunds: 'Refunds',
  quick_voids: 'Quick Voids',
  after_close_voids: 'Voids After The Day Ended',
  manual_payouts: 'Manual Cash-Outs',
  own_void_large: 'Large Void Of Own Transaction',
});

const TYPE_LABELS = Object.freeze({
  buy_in: 'Buy-In',
  add_on: 'Add-On',
  cash_out: 'Cash-Out',
  time_purchase: 'Time Purchase',
  membership: 'Membership',
  chip_fill: 'Chip Fill',
  table_credit: 'Table Credit',
  promo_payout: 'Promotion Payout',
});

export function formatWatchValue(value, basis) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '--';
  if (basis === 'amount') return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return String(Math.round(n * 100) / 100);
}

function formatStamp(stamp, timeZone) {
  if (!stamp) return '--';
  const d = new Date(stamp);
  if (Number.isNaN(d.getTime())) return '--';
  try {
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
  } catch {
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
}

function findingKey(f) {
  return `${f.staff_id ?? 'none'}:${f.metric}:${f.basis}:${f.row_ids?.[0] ?? ''}`;
}

export default function CageExceptionsSection({ venueId, date = 'today', refreshKey = 0 }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [openKey, setOpenKey] = useState('');

  const load = useCallback(async (signal) => {
    if (!venueId) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams({ venue_id: String(venueId), date: date || 'today' });
      const res = await commanderFetch(`/api/commander/cashier/exception-watch?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Cage Exceptions'));
        setData(null);
        return;
      }
      setData(asObject(apiData(json)));
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Cage Exceptions');
      setData(null);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, date]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load, refreshKey, reloadTick]);

  useEffect(() => { setOpenKey(''); }, [date, venueId]);

  const findings = asArray(data?.findings);
  const rowsById = new Map(asArray(data?.rows).map((r) => [String(r.id), r]));
  const timeZone = data?.time_zone || '';
  const baseline = asObject(data?.baseline);

  return (
    <SatinPanel
      as="section"
      depth="raised"
      id="cage-exceptions"
      aria-labelledby="cage-exceptions-heading"
      data-cage-exceptions=""
      className="rounded-xl p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldAlert className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <h2 id="cage-exceptions-heading" className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">
            Cage Exceptions
          </h2>
          {!loading && !loadError && (
            <span className={`text-xs px-2 py-0.5 rounded font-semibold border ${findings.length ? 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#FCA5A5]' : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]'}`}>
              {findings.length}
            </span>
          )}
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => setReloadTick((n) => n + 1)}
          disabled={loading}
          className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          aria-label="Refresh Cage Exceptions"
        >
          <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
        </SatinButton>
      </div>

      <p className="text-xs text-[#93A9C0]">
        Each Cashier Compared With Their Own Previous 28 Business Days. For Review, Not Proof Of Wrongdoing.
      </p>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#BDD0E2]">
          <Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" aria-hidden="true" />
          <span>Loading Cage Exceptions...</span>
        </div>
      ) : loadError ? (
        <div role="alert" data-cage-exceptions-error="" className="bg-[#040D18] border border-[#EF4444]/40 rounded-xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-[#F2F7FF]">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
            <span>{loadError}</span>
          </div>
          <SatinButton variant="secondary" size="sm" onClick={() => setReloadTick((n) => n + 1)} className="min-h-[44px] px-3.5 py-2 text-xs font-semibold shrink-0">
            Retry
          </SatinButton>
        </div>
      ) : findings.length === 0 ? (
        <p data-cage-exceptions-empty="" className="text-xs text-[#BDD0E2] py-4 text-center">
          No Cage Exceptions For This Business Day
        </p>
      ) : (
        <ul className="space-y-2">
          {findings.map((f) => {
            const key = findingKey(f);
            const open = openKey === key;
            const own = f.reason_code === 'OWN_VOID_OVER_LIMIT';
            return (
              <li key={key}>
                <SatinPanel depth="row" className="rounded-lg p-3 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm font-bold text-white">{f.staff_name}</p>
                      <p className="text-xs font-semibold text-[#FCA5A5]">
                        <span>{METRIC_LABELS[f.metric] || f.metric}</span>
                        {' '}
                        <span className="text-[#93A9C0]">({f.basis === 'amount' ? 'Amount' : 'Count'})</span>
                      </p>
                      {own ? (
                        <p className="text-xs text-[#BDD0E2]">
                          <span>Voided Their Own Transaction For</span>{' '}
                          <span className="font-semibold text-white">{formatWatchValue(f.today, 'amount')}</span>{' '}
                          <span>Flag Limit</span>{' '}
                          <span>{formatWatchValue(f.floor, 'amount')}</span>
                        </p>
                      ) : (
                        <p className="text-xs text-[#BDD0E2] flex flex-wrap gap-x-3 gap-y-0.5">
                          <span><span>Today</span>{' '}<span className="font-semibold text-white">{formatWatchValue(f.today, f.basis)}</span></span>
                          <span><span>Median Day</span>{' '}<span>{formatWatchValue(f.baseline_median, f.basis)}</span></span>
                          <span><span>90th Percentile</span>{' '}<span>{formatWatchValue(f.baseline_p90, f.basis)}</span></span>
                          <span><span>Floor</span>{' '}<span>{formatWatchValue(f.floor, f.basis)}</span></span>
                        </p>
                      )}
                    </div>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      pressed={open}
                      onClick={() => setOpenKey(open ? '' : key)}
                      className="min-h-[44px] px-3 py-2 text-xs font-semibold shrink-0"
                    >
                      {open ? 'Hide Transactions' : 'Show Transactions'}
                    </SatinButton>
                  </div>
                  {open && (
                    <ul className="space-y-1" data-cage-exceptions-rows="">
                      {asArray(f.row_ids).map((rid) => {
                        const r = rowsById.get(String(rid));
                        if (!r) return null;
                        return (
                          <li key={rid} className="bg-[#040D18] rounded-lg px-3 py-2 text-xs text-[#BDD0E2] flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-semibold text-white">
                                <span>#{r.id}</span>{' '}
                                <span>{TYPE_LABELS[r.type] || r.type}</span>{' '}
                                <span>{r.player_name || 'Walk-In'}</span>
                              </p>
                              <p>
                                <span>Rung</span>{' '}<span>{formatStamp(r.created_at, timeZone)}</span>{' '}
                                <span>By</span>{' '}<span>{r.processed_by_name || 'Unattributed'}</span>
                              </p>
                              {r.voided_at && (
                                <p>
                                  <span>Voided</span>{' '}<span>{formatStamp(r.voided_at, timeZone)}</span>{' '}
                                  <span>By</span>{' '}<span>{r.voided_by_name || 'Unattributed'}</span>
                                </p>
                              )}
                              {r.void_reason && (<p><span>Reason</span>{' '}<span>{r.void_reason}</span></p>)}
                            </div>
                            <span className="font-bold text-white shrink-0">{formatWatchValue(r.amount, 'amount')}</span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </SatinPanel>
              </li>
            );
          })}
        </ul>
      )}

      {!loading && !loadError && baseline.start_date && (
        <p className="text-xs text-[#93A9C0]">
          <span>Baseline</span>{' '}<span>{baseline.start_date}</span>{' '}<span>To</span>{' '}<span>{baseline.end_date}</span>
        </p>
      )}
    </SatinPanel>
  );
}
