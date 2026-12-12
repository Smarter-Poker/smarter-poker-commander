/**
 * ReportFreshnessBar
 *
 * Accessible bar showing the "Data As Of <timestamp> · <timeZone> · Rollover <hour>:00"
 * stamp alongside a SatinButton refresh trigger and optional right-side controls.
 * Hydration-safe: renders a deterministic placeholder until a client timestamp is supplied.
 */
import { useMemo } from 'react';
import { Clock, RefreshCw } from 'lucide-react';
import { SatinButton } from '../shared/Satin';

function formatAsOfStamp(asOf, timeZone) {
  if (!asOf) return '--';
  const d = asOf instanceof Date ? asOf : new Date(asOf);
  if (Number.isNaN(d.getTime())) return '--';
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      timeZone: timeZone || undefined,
    }).format(d);
  } catch {
    return d.toISOString().replace('T', ' ').slice(0, 19);
  }
}

export default function ReportFreshnessBar({
  asOf = null,
  timeZone = '',
  rolloverHour = 0,
  onRefresh,
  refreshing = false,
  className = '',
  children = null,
}) {
  const formattedStamp = useMemo(() => formatAsOfStamp(asOf, timeZone), [asOf, timeZone]);
  const safeHour = Number.isFinite(Number(rolloverHour)) ? Math.max(0, Math.min(23, Math.floor(Number(rolloverHour)))) : 0;
  const rolloverLabel = `${safeHour}:00`;
  const tzLabel = timeZone || 'Venue Time';

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#0A1829] border border-[#445E77]/80 text-xs text-[#BDD0E2] ${className}`}
      data-report-freshness-bar=""
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
        <Clock className="w-3.5 h-3.5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
        <span className="font-semibold text-[#F2F7FF]">
          Data As Of {formattedStamp}
        </span>
        <span aria-hidden="true" className="text-[#5A7590]">&middot;</span>
        <span>{tzLabel}</span>
        <span aria-hidden="true" className="text-[#5A7590]">&middot;</span>
        <span>Rollover {rolloverLabel}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 ml-auto">
        {children}
        {typeof onRefresh === 'function' && (
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={onRefresh}
            disabled={refreshing}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            aria-label="Refresh Report Data"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#F2F7FF] ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </SatinButton>
        )}
      </div>
    </div>
  );
}
