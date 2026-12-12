/**
 * End-of-shift floor report (2026-12-11, Wave 2 Dealer Breakdown & Trends).
 *
 * GET /api/commander/reports/floor-shift for a venue business day, or one
 * shift of it: floor call counts with median and 90th percentile time to
 * claim, dealer pushes on time vs late, must-move fill times, table
 * occupancy by hour, per-dealer breakdown, and shift-over-shift comparison
 * against the trailing 4 same-weekday shifts. Exports CSV and prints like
 * the other reports (including dealer breakdown and trends).
 */
import { useCallback, useEffect, useState } from 'react';
import { Download, Loader2, Printer, TrendingUp, Users } from 'lucide-react';
import CommanderMetricCard from '../shared/CommanderMetricCard';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import { downloadCsv, openPrintReport } from '../../../lib/commander/reportExport';
import { formatDurationSec, floorReportSections } from '../../../lib/commander/floorRecords';

const INTERVALS = [15, 20, 30, 40, 45, 60];
const input = 'min-h-11 rounded-lg border border-[#445E77] bg-[#040D18] px-2 text-sm text-white';

const TREND_METRIC_DEFS = [
  { key: 'call_claim_avg_sec', label: 'Average Time To Claim', kind: 'sec', lowerIsBetter: true },
  { key: 'call_resolve_avg_sec', label: 'Average Time To Resolve', kind: 'sec', lowerIsBetter: true },
  { key: 'on_time_push_pct', label: 'On-Time Push Rate', kind: 'pct', lowerIsBetter: false },
  { key: 'must_move_avg_sec', label: 'Average Must-Move Fill', kind: 'sec', lowerIsBetter: true },
  { key: 'peak_occupied_seats', label: 'Peak Occupied Seats', kind: 'num', lowerIsBetter: false },
];

export function formatTrendValue(value, kind) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return 'No Data';
  if (kind === 'sec') return formatDurationSec(value);
  if (kind === 'pct') return `${value}%`;
  return String(value);
}

export function formatTrendDelta(delta, kind) {
  if (delta === null || delta === undefined || !Number.isFinite(Number(delta))) return 'No Prior Data';
  const n = Number(delta);
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (kind === 'sec') return `${sign}${formatDurationSec(abs)}`;
  if (kind === 'pct') return `${sign}${abs}%`;
  return `${sign}${abs}`;
}

export function buildExtendedFloorReportSections(report) {
  const baseSections = floorReportSections(report);
  const dealerRows = asArray(report?.dealer_breakdown).map((d) => [
    d.dealer_name || 'Dealer',
    d.downs_dealt ?? 0,
    d.total_minutes ?? 0,
    d.avg_down_minutes === null || d.avg_down_minutes === undefined ? 'No Data' : `${d.avg_down_minutes} Min`,
    d.late_pushes ?? 0,
    d.break_count ?? 0,
  ]);
  const dealerSection = {
    title: 'Per-Dealer Breakdown',
    headers: ['Dealer', 'Downs Dealt', 'Total Minutes', 'Average Down', 'Late Pushes', 'Breaks'],
    rows: dealerRows,
  };

  const trend = asObject(report?.trend_comparison);
  const metrics = asObject(trend.metrics);
  const trendSection = {
    title: `Shift-Over-Shift Trends (This ${trend.weekday || 'Shift'} Vs ${trend.comparison_label || '4-Week Average'})`,
    headers: ['Metric', 'Selected Shift', trend.comparison_label || '4-Week Average', 'Delta', 'Prior Shifts Sampled'],
    rows: TREND_METRIC_DEFS.map((def) => {
      const m = asObject(metrics[def.key]);
      return [
        def.label,
        formatTrendValue(m.current, def.kind),
        m.baseline_avg === null || m.baseline_avg === undefined ? 'No Prior Data' : formatTrendValue(m.baseline_avg, def.kind),
        formatTrendDelta(m.delta, def.kind),
        `${m.sample_shifts ?? 0} Of 4`,
      ];
    }),
  };

  return [...baseSections, dealerSection, trendSection];
}

function Section({ title, icon: Icon = null, children }) {
  return (
    <section className="cmd-panel rounded-xl border border-[#445E77] bg-[#0A1829] p-4">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-white">
        {Icon && <Icon className="h-4 w-4 text-[#F2F7FF]" aria-hidden="true" />}
        <span>{title}</span>
      </h3>
      {children}
    </section>
  );
}

function Table({ headers, rows, empty }) {
  if (!rows.length) return <p className="text-sm text-[#BDD0E2]">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr>{headers.map((h) => <th key={h} className="border-b border-[#445E77] px-2 py-2 font-semibold text-[#9FB3C8]">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-[#132A42]">
              {row.map((cell, j) => <td key={j} className="px-2 py-2 text-[#F2F7FF]">{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function FloorShiftReport({ venueId, venueName = '', refreshKey = 0 }) {
  const [date, setDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [interval, setIntervalMinutes] = useState(30);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (params, signal) => {
    if (!venueId) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ venue_id: String(venueId), push_interval_minutes: String(params.interval) });
      if (params.date) qs.set('date', params.date);
      if (params.startTime) qs.set('start_time', params.startTime);
      if (params.endTime) qs.set('end_time', params.endTime);
      const res = await commanderFetch(`/api/commander/reports/floor-shift?${qs.toString()}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setError(apiError(res, json, 'The Floor Report'));
        return;
      }
      const data = apiData(json);
      setReport(data);
      setDate(data.business_date || params.date || '');
      setError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError('Could Not Load The Floor Report');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  // First load and page-level refreshes keep the chosen day and shift.
  useEffect(() => {
    const controller = new AbortController();
    load({ date, startTime, endTime, interval }, controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, refreshKey]);

  const calls = asObject(report?.floor_calls);
  const pushes = asObject(report?.dealer_pushes);
  const moves = asObject(report?.must_move);
  const occupancy = asArray(report?.occupancy);
  const dealerBreakdown = asArray(report?.dealer_breakdown);
  const trendComparison = asObject(report?.trend_comparison);
  const trendMetrics = asObject(trendComparison.metrics);
  const baseSections = report ? floorReportSections(report) : [];
  const exportSections = report ? buildExtendedFloorReportSections(report) : [];
  const shiftLabel = report?.shift ? ` ${report.shift.start_time || 'Day Start'} To ${report.shift.end_time || 'Day End'}` : '';
  const fileStem = `floor-report-${report?.business_date || 'day'}`;

  const exportCsv = () => downloadCsv({ filename: `${fileStem}.csv`, sections: exportSections });
  const print = () => openPrintReport({
    title: 'End-Of-Shift Floor Report',
    subtitle: `Business Day ${report?.business_date || ''}${shiftLabel}`,
    venueName,
    summaryPairs: [
      { label: 'Floor Calls', value: String(calls.total ?? 0) },
      { label: 'Median Time To Claim', value: formatDurationSec(calls.claim?.median_sec) },
      { label: 'Pushes On Time', value: `${pushes.on_time ?? 0} Of ${pushes.total ?? 0}` },
      { label: 'Must-Move Transfers', value: String(moves.transfers ?? 0) },
    ],
    sections: exportSections,
  });

  return (
    <div className="space-y-4" data-floor-shift-report>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => { e.preventDefault(); load({ date, startTime, endTime, interval }); }}
      >
        <label className="flex flex-col text-xs font-semibold text-[#BDD0E2]">
          Business Day
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col text-xs font-semibold text-[#BDD0E2]">
          Shift Start
          <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col text-xs font-semibold text-[#BDD0E2]">
          Shift End
          <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col text-xs font-semibold text-[#BDD0E2]">
          Push Interval
          <select value={interval} onChange={(e) => setIntervalMinutes(Number(e.target.value))} className={input}>
            {INTERVALS.map((m) => <option key={m} value={m}>{m} Minutes</option>)}
          </select>
        </label>
        <button type="submit" disabled={loading} className="min-h-11 rounded-lg bg-[#0C55C0] px-3 text-sm font-semibold text-white disabled:opacity-50">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : 'Run Report'}
        </button>
        <button type="button" onClick={exportCsv} disabled={!report} className="min-h-11 rounded-lg border border-[#5A7590] bg-[#132A42] px-3 text-sm font-semibold text-white disabled:opacity-50 flex items-center gap-1.5">
          <Download className="h-4 w-4 text-[#F2F7FF]" aria-hidden="true" /> CSV
        </button>
        <button type="button" onClick={print} disabled={!report} className="min-h-11 rounded-lg border border-[#5A7590] bg-[#132A42] px-3 text-sm font-semibold text-white disabled:opacity-50 flex items-center gap-1.5">
          <Printer className="h-4 w-4 text-[#F2F7FF]" aria-hidden="true" /> Print
        </button>
      </form>
      <p className="text-xs text-[#9FB3C8]">Leave Shift Start And End Empty For The Whole Business Day.</p>

      {error && <p role="alert" className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/15 p-3 text-sm font-semibold text-[#EF4444]">{error}</p>}
      {asArray(report?.unavailable).length > 0 && (
        <p className="text-xs font-semibold text-[#F2F7FF]">Not Included, Could Not Be Read: {asArray(report.unavailable).join(', ')}</p>
      )}

      {report && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <CommanderMetricCard label="Floor Calls" value={calls.total ?? 0} />
            <CommanderMetricCard label="Median Time To Claim" value={formatDurationSec(calls.claim?.median_sec)} />
            <CommanderMetricCard label="90th Percentile To Claim" value={formatDurationSec(calls.claim?.p90_sec)} />
            <CommanderMetricCard label="Time To Resolve" value={calls.resolve?.recorded ? formatDurationSec(calls.resolve.median_sec) : 'Not Recorded'} />
            <CommanderMetricCard label="Pushes On Time" value={`${pushes.on_time ?? 0} Of ${pushes.total ?? 0}`} />
            <CommanderMetricCard label="Late Pushes" value={pushes.late ?? 0} />
            <CommanderMetricCard label="Must-Move Transfers" value={moves.transfers ?? 0} />
            <CommanderMetricCard label="Median Must-Move Fill" value={formatDurationSec(moves.median_sec)} />
          </div>
          {(calls.total ?? 0) > 0 && !calls.resolve?.recorded && (
            <p className="text-xs text-[#9FB3C8]">No Resolved Calls In This Window Have A Recorded Resolve Timestamp.</p>
          )}

          {/* Shift-Over-Shift Trends (Trailing 4 Same-Weekday Shifts) */}
          <Section
            icon={TrendingUp}
            title={`Shift-Over-Shift Trends: This ${trendComparison.weekday || 'Shift'} Vs ${trendComparison.comparison_label || '4-Week Average'}`}
          >
            {trendComparison.prior_shifts_with_data === 0 ? (
              <p className="text-xs text-[#9FB3C8] mb-3">
                No Prior {trendComparison.weekday || 'Same-Weekday'} Shift Data Recorded In The Last 4 Weeks.
              </p>
            ) : (
              <p className="text-xs text-[#9FB3C8] mb-3">
                Compared Against {trendComparison.prior_shifts_with_data} Prior {trendComparison.weekday || 'Same-Weekday'} {trendComparison.prior_shifts_with_data === 1 ? 'Shift' : 'Shifts'} With Recorded Data.
              </p>
            )}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5" data-trend-comparison="">
              {TREND_METRIC_DEFS.map((def) => {
                const m = asObject(trendMetrics[def.key]);
                const hasDelta = m.delta !== null && m.delta !== undefined && Number.isFinite(Number(m.delta));
                const improved = hasDelta && (def.lowerIsBetter ? Number(m.delta) < 0 : Number(m.delta) > 0);
                const regressed = hasDelta && (def.lowerIsBetter ? Number(m.delta) > 0 : Number(m.delta) < 0);
                const deltaColor = improved ? 'text-[#F2F7FF]' : regressed ? 'text-[#EF4444]' : 'text-[#BDD0E2]';
                return (
                  <div key={def.key} className="rounded-xl border border-[#2A4560] bg-[#040D18] p-3 space-y-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#9FB3C8]">{def.label}</p>
                    <p className="text-lg font-extrabold text-white">{formatTrendValue(m.current, def.kind)}</p>
                    <p className="text-xs text-[#BDD0E2]">
                      Avg: {m.baseline_avg === null || m.baseline_avg === undefined ? 'No Prior Data' : formatTrendValue(m.baseline_avg, def.kind)}
                    </p>
                    <p className={`text-xs font-bold ${deltaColor}`}>
                      {hasDelta ? `Delta: ${formatTrendDelta(m.delta, def.kind)}` : 'No Prior Baseline'}
                    </p>
                  </div>
                );
              })}
            </div>
          </Section>

          {/* Per-Dealer Breakdown */}
          <Section icon={Users} title={`Per-Dealer Breakdown (${dealerBreakdown.length})`}>
            <Table
              headers={['Dealer', 'Downs Dealt', 'Total Minutes', 'Average Down', 'Late Pushes', 'Breaks']}
              rows={dealerBreakdown.map((d) => [
                d.dealer_name || 'Dealer',
                d.downs_dealt ?? 0,
                d.total_minutes ?? 0,
                d.avg_down_minutes === null || d.avg_down_minutes === undefined ? 'No Data' : `${d.avg_down_minutes} Min`,
                d.late_pushes ?? 0,
                d.break_count ?? 0,
              ])}
              empty="No Dealer Rotations Recorded In This Window"
            />
          </Section>

          {baseSections.map((s) => (
            <Section key={s.title} title={s.title}>
              <Table headers={s.headers} rows={s.rows} empty="Nothing Recorded In This Window" />
            </Section>
          ))}
          {occupancy.length === 0 && <p className="text-sm text-[#BDD0E2]">No Hours In This Window</p>}
        </>
      )}
    </div>
  );
}
