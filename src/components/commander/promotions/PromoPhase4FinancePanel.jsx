/**
 * Phase 4 Finance & Compliance Integration Panel (Items #9 W-2G Queue & #19 Solvency Forecast)
 *
 * Lazily mounts the real W2gFilingQueuePanel (gated by report.tax) and
 * JackpotSolvencyForecastPanel (gated by promotion.view) via next/dynamic
 * so initial route bundle budgets remain slim while reading live authoritative
 * JSON schemas directly from /api/commander/promotions/w2g-queue and
 * /api/commander/promotions/solvency-forecast.
 */
import dynamic from 'next/dynamic';
import { Loader2 } from 'lucide-react';
import { canDo } from '../../../lib/commander/promotionRoles';

const PanelLoadingFallback = () => (
  <div className="py-8 flex justify-center">
    <Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" aria-hidden="true" />
  </div>
);

const W2gFilingQueuePanel = dynamic(
  () => import('./W2gFilingQueuePanel'),
  { ssr: false, loading: PanelLoadingFallback }
);

const JackpotSolvencyForecastPanel = dynamic(
  () => import('./JackpotSolvencyForecastPanel'),
  { ssr: false, loading: PanelLoadingFallback }
);

export default function PromoPhase4FinancePanel({ venueId, staff }) {
  const canViewTax = canDo(staff, 'report.tax');
  const canViewSolvency = canDo(staff, 'promotion.view');

  if (!venueId || (!canViewTax && !canViewSolvency)) return null;

  return (
    <div className="space-y-4 mb-4">
      {canViewSolvency && (
        <div data-testid="promo-solvency-forecast-panel">
          <JackpotSolvencyForecastPanel venueId={venueId} />
        </div>
      )}
      {canViewTax && (
        <div data-testid="promo-w2g-queue-panel">
          <W2gFilingQueuePanel venueId={venueId} staff={staff} />
        </div>
      )}
    </div>
  );
}
