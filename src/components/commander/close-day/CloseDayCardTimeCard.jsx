import Link from 'next/link';
import { AlertTriangle, Clock } from 'lucide-react';
import { asNumber } from '../../../lib/commander/apiShape';

function formatSignedMinutes(value) {
  const n = Math.round(Number(value) || 0);
  if (n > 0) return `+${n}m`;
  if (n < 0) return `${n}m`;
  return '0m';
}

function formatSignedMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '$0.00';
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n > 0) return `+$${abs}`;
  if (n < 0) return `-$${abs}`;
  return '$0.00';
}

export default function CloseDayCardTimeCard({ cardTimeAdjustments }) {
  if (!cardTimeAdjustments) return null;
  const count = asNumber(cardTimeAdjustments.count, 0);
  const highValueCount = asNumber(cardTimeAdjustments.high_value_count, 0);
  const reversalCount = asNumber(cardTimeAdjustments.reversal_count, 0);
  const addedMinutes = asNumber(cardTimeAdjustments.added_minutes, 0);
  const deductedMinutes = asNumber(cardTimeAdjustments.deducted_minutes, 0);
  const reversedMinutes = asNumber(cardTimeAdjustments.reversed_minutes, 0);
  const netMinutes = asNumber(cardTimeAdjustments.net_minutes, 0);
  const hasAlerts = highValueCount > 0 || reversalCount > 0;

  return (
    <section
      aria-label="Manual Card Time Reconciliation"
      data-testid="close-day-card-time-reconciliation"
      className={`rounded-xl border bg-[#0A1829] p-4 space-y-3 ${
        hasAlerts ? 'border-[#EF4444]/60' : 'border-[#445E77]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Clock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          <h3 className="text-sm font-bold text-[#F2F7FF] uppercase tracking-wider">
            Manual Card Time Reconciliation
          </h3>
          <span className="text-xs px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[#F2F7FF] font-semibold">
            {count}
          </span>
          {highValueCount > 0 && (
            <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5] font-semibold">
              <AlertTriangle className="w-3 h-3 text-[#EF4444]" aria-hidden="true" />
              {highValueCount} High Value
            </span>
          )}
          {reversalCount > 0 && (
            <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] font-semibold">
              {reversalCount} {reversalCount === 1 ? 'Reversal' : 'Reversals'}
            </span>
          )}
        </div>
        <Link
          href="/commander/reports/daily-summary?section=card-time"
          className="text-xs font-semibold text-[#F2F7FF] underline decoration-[#445E77] hover:decoration-[#F2F7FF]"
        >
          Inspect Full Report
        </Link>
      </div>

      {count === 0 ? (
        <p className="text-xs text-[#BDD0E2]">
          0 Manual Card Time Adjustments Recorded For This Business Day.
        </p>
      ) : (
        <>
          {hasAlerts && (
            <div
              role="alert"
              className="px-3 py-2 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 text-xs text-[#F2F7FF] flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              <span>
                Review {reversalCount} {reversalCount === 1 ? 'Reversal' : 'Reversals'} And {highValueCount} High-Value {highValueCount === 1 ? 'Adjustment' : 'Adjustments'} Before Final Close-Day Sign-Off.
              </span>
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5 text-center">
              <div className="text-xs text-[#9FB3C8]">Added</div>
              <div className="text-sm font-bold text-[#F2F7FF]">
                {addedMinutes > 0 ? `+${addedMinutes}m` : '0m'}
              </div>
            </div>
            <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5 text-center">
              <div className="text-xs text-[#9FB3C8]">Deducted</div>
              <div className={`text-sm font-bold ${deductedMinutes > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                {deductedMinutes > 0 ? `-${deductedMinutes}m` : '0m'}
              </div>
            </div>
            <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5 text-center">
              <div className="text-xs text-[#9FB3C8]">Reversals</div>
              <div className={`text-sm font-bold ${reversalCount > 0 ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}>
                {reversalCount} ({reversedMinutes}m)
              </div>
            </div>
            <div className="rounded-lg bg-[#040D18] border border-[#2A4560] p-2.5 text-center">
              <div className="text-xs text-[#9FB3C8]">Net Time</div>
              <div className={`text-sm font-bold ${netMinutes < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                {formatSignedMinutes(netMinutes)}
              </div>
              {Number(cardTimeAdjustments.hourly_rate) > 0 && cardTimeAdjustments.estimated_value_net !== null && cardTimeAdjustments.estimated_value_net !== undefined && (
                <div className="text-xs text-[#9FB3C8]">
                  {formatSignedMoney(cardTimeAdjustments.estimated_value_net)} (@ ${Number(cardTimeAdjustments.hourly_rate).toFixed(2)}/Hr)
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
