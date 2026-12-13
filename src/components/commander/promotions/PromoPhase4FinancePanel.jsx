/**
 * Phase 4 Finance & Compliance Integration Panel (Items #9 W-2G Queue & #19 Solvency Forecast)
 *
 * Reads /api/commander/promotions/w2g-queue and /api/commander/promotions/solvency-forecast
 * for managers/owners. Gracefully degrades to hidden (zero errors) when either
 * endpoint returns 404/405/501 before backend deployment, and renders live cards
 * automatically once deployed.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { FileText, ShieldAlert, TrendingUp } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, readJson } from '../../../lib/commander/apiShape';
import { canDo } from '../../../lib/commander/promotionRoles';
import { SatinPanel } from '../shared/Satin';

export default function PromoPhase4FinancePanel({ venueId, staff }) {
  const canView = canDo(staff, 'promotions.results');
  const [w2gQueue, setW2gQueue] = useState(null);
  const [solvency, setSolvency] = useState(null);

  useEffect(() => {
    if (!venueId || !canView) return undefined;
    const ctrl = new AbortController();

    async function probe(url, onData) {
      try {
        const res = await commanderFetch(url, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 403) {
          onData(null);
          return;
        }
        const json = await readJson(res);
        if (!res.ok || json?.success === false) {
          onData(null);
          return;
        }
        onData(apiData(json));
      } catch {
        if (!ctrl.signal.aborted) onData(null);
      }
    }

    probe(`/api/commander/promotions/w2g-queue?venue_id=${encodeURIComponent(venueId)}`, setW2gQueue);
    probe(`/api/commander/promotions/solvency-forecast?venue_id=${encodeURIComponent(venueId)}`, setSolvency);
    return () => ctrl.abort();
  }, [venueId, canView]);

  if (!canView || (!w2gQueue && !solvency)) return null;

  const pendingItems = w2gQueue ? asArray(w2gQueue.items || w2gQueue.queue || w2gQueue.pending) : [];
  const pendingCount = w2gQueue ? asNumber(w2gQueue.pending_count ?? w2gQueue.count, pendingItems.length) : 0;
  const pendingTotal = w2gQueue ? asNumber(w2gQueue.total_amount ?? w2gQueue.pending_amount, 0) : 0;

  const reserveBalance = solvency ? asNumber(solvency.reserve_balance ?? solvency.current_reserve, 0) : 0;
  const runwayDays = solvency?.runway_days ?? solvency?.projected_runway_days ?? null;
  const dailyNet = solvency ? asNumber(solvency.projected_daily_net ?? solvency.daily_net, 0) : 0;
  const isUnderfunded = Boolean(solvency?.underfunded || (runwayDays !== null && Number(runwayDays) < 14));

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-4">
      {w2gQueue && (
        <SatinPanel className="rounded-xl p-4 space-y-2" data-testid="promo-w2g-queue-panel">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              <h3 className="text-sm font-bold text-white">W-2G Tax Filing Queue</h3>
            </div>
            <Link
              href="/commander/reports/tax-compliance"
              className="text-xs font-semibold text-[#F2F7FF] underline"
            >
              Open Tax Desk
            </Link>
          </div>
          <p className="text-xs text-[#BDD0E2]">
            {pendingCount} Pending Filing{pendingCount === 1 ? '' : 's'} · ${pendingTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Reportable
          </p>
        </SatinPanel>
      )}

      {solvency && (
        <SatinPanel className="rounded-xl p-4 space-y-2" data-testid="promo-solvency-forecast-panel">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {isUnderfunded ? (
                <ShieldAlert className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
              ) : (
                <TrendingUp className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              )}
              <h3 className="text-sm font-bold text-white">Promo Solvency Forecast</h3>
            </div>
            {runwayDays !== null && (
              <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${
                isUnderfunded ? 'bg-[#EF4444]/15 text-[#FCA5A5]' : 'bg-[#1054AE]/20 text-[#F2F7FF]'
              }`}>
                {runwayDays} Day Runway
              </span>
            )}
          </div>
          <p className="text-xs text-[#BDD0E2]">
            Reserve: ${reserveBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · Daily Net: {dailyNet >= 0 ? '+' : '-'}${Math.abs(dailyNet).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </p>
        </SatinPanel>
      )}
    </div>
  );
}
