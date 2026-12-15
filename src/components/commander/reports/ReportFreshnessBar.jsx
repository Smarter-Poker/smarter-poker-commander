/**
 * ReportFreshnessBar
 *
 * Accessible bar showing the "Data As Of <timestamp> · <timeZone> · Rollover <hour>:00"
 * stamp alongside a SatinButton refresh trigger and optional right-side controls.
 * Hydration-safe: renders a deterministic placeholder until a client timestamp is supplied.
 */
import { useMemo } from 'react';
import { Clock, RefreshCw } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import styles from './CobaltReports.module.css';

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
    <SatinPanel
      depth="inset"
      className={`${styles.reportControlPanel} ${className}`}
      data-report-freshness-bar=""
    >
      <div className={styles.reportControlMeta}>
        <Clock className="w-3.5 h-3.5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
        <strong>
          Data As Of {formattedStamp}
        </strong>
        <span aria-hidden="true" className="text-[#5A7590]">&middot;</span>
        <span>{tzLabel}</span>
        <span aria-hidden="true" className="text-[#5A7590]">&middot;</span>
        <span>Rollover {rolloverLabel}</span>
      </div>
      <div className={styles.reportControlActions}>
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
    </SatinPanel>
  );
}
