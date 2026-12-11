/**
 * End-of-shift floor report (2026-12-11), a tab of Staff Activity.
 *
 * GET /api/commander/reports/floor-shift for a venue business day, or one
 * shift of it: floor call counts with median and 90th percentile time to
 * claim, dealer pushes on time vs late, must-move fill times and table
 * occupancy by hour. Exports CSV and prints like the other reports.
 */
import { useCallback, useEffect, useState } from 'react';
import { Download, Loader2, Printer } from 'lucide-react';
import CommanderMetricCard from '../shared/CommanderMetricCard';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asObject, readJson } from '../../../lib/commander/apiShape';
import { downloadCsv, openPrintReport } from '../../../lib/commander/reportExport';
import { formatDurationSec, floorReportSections } from '../../../lib/commander/floorRecords';

const INTERVALS = [15, 20, 30, 40, 45, 60];
const input = 'min-h-11 rounded-lg border border-[#445E77] bg-[#040D18] px-2 text-sm text-white';

function Section({ title, children }) {
  return (
    <section className="cmd-panel rounded-xl border border-[#445E77] bg-[#0A1829] p-4">
      <h3 className="mb-3 text-sm font-bold text-white">{title}</h3>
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
  const sections = report ? floorReportSections(report) : [];
  const shiftLabel = report?.shift ? ` ${report.shift.start_time || 'Day Start'} To ${report.shift.end_time || 'Day End'}` : '';
  const fileStem = `floor-report-${report?.business_date || 'day'}`;

  const exportCsv = () => downloadCsv({ filename: `${fileStem}.csv`, sections });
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
    sections,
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
          <Download className="h-4 w-4 text-[#86DAFF]" aria-hidden="true" /> CSV
        </button>
        <button type="button" onClick={print} disabled={!report} className="min-h-11 rounded-lg border border-[#5A7590] bg-[#132A42] px-3 text-sm font-semibold text-white disabled:opacity-50 flex items-center gap-1.5">
          <Printer className="h-4 w-4 text-[#86DAFF]" aria-hidden="true" /> Print
        </button>
      </form>
      <p className="text-xs text-[#9FB3C8]">Leave Shift Start And End Empty For The Whole Business Day.</p>

      {error && <p role="alert" className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/15 p-3 text-sm font-semibold text-[#EF4444]">{error}</p>}
      {asArray(report?.unavailable).length > 0 && (
        <p className="text-xs font-semibold text-[#22D3EE]">Not Included, Could Not Be Read: {asArray(report.unavailable).join(', ')}</p>
      )}

      {report && !error && (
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
          {!calls.resolve?.recorded && (
            <p className="text-xs text-[#9FB3C8]">Floor Calls Record When They Are Claimed But Not When They Are Resolved, So Time To Resolve Is Not Recorded.</p>
          )}
          {sections.map((s) => (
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
