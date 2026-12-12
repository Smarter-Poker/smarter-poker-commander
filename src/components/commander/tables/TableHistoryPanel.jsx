/**
 * Table History: one timeline per table (2026-12-11, Wave 2 Dispute Export).
 *
 * Every recorded event of the table in time order, from
 * GET /api/commander/tables/timeline. Defaults to the current venue business
 * day; the From and To dates pick up to 7 business days.
 *
 * Includes category filtering, RFC-4180 CSV export with formula-injection
 * protection (`table-<num>-history-<date>.csv`), and Print / PDF Dispute Sheet.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Loader2, Printer } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { buildCsvString, downloadCsv, openPrintReport } from '../../../lib/commander/reportExport';
import { SatinButton, SatinChip } from '../shared/Satin';

export const KIND_LABELS = Object.freeze({
  game_opened: 'Game',
  game_closed: 'Game',
  dealer_in: 'Dealer',
  dealer_out: 'Dealer',
  call_created: 'Floor Call',
  call_claimed: 'Floor Call',
  call_resolved: 'Floor Call',
  session_started: 'Session',
  session_ended: 'Session',
  transfer_in: 'Must-Move',
  transfer_out: 'Must-Move',
  hold_changed: 'Seat Hold',
  table_maintenance_opened: 'Maintenance',
  table_maintenance_resolved: 'Maintenance',
  maintenance_opened: 'Maintenance',
  maintenance_resolved: 'Maintenance',
});

export const HISTORY_FILTER_OPTIONS = Object.freeze([
  { key: 'all', label: 'All Events' },
  { key: 'Game', label: 'Games' },
  { key: 'Dealer', label: 'Dealers' },
  { key: 'Floor Call', label: 'Floor Calls' },
  { key: 'Seat Hold', label: 'Seat Holds' },
  { key: 'Must-Move', label: 'Must-Move' },
  { key: 'Session', label: 'Sessions' },
  { key: 'Maintenance', label: 'Maintenance' },
]);

export function historyCategoryOf(kind) {
  return KIND_LABELS[kind] || 'Event';
}

export function filterHistoryEvents(events, categoryFilter = 'all') {
  const list = asArray(events);
  if (!categoryFilter || categoryFilter === 'all') return list;
  return list.filter((ev) => historyCategoryOf(ev?.kind) === categoryFilter);
}

export function formatAt(at, timeZone, multiDay) {
  try {
    return new Date(at).toLocaleString('en-US', {
      timeZone: timeZone || undefined,
      ...(multiDay ? { month: 'short', day: 'numeric' } : {}),
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return new Date(at).toLocaleString();
  }
}

export function buildTableHistoryFilename(tableNumber, from, to) {
  const num = String(tableNumber ?? 'unknown').replace(/[^a-zA-Z0-9_-]/g, '') || 'unknown';
  const cleanFrom = String(from || '').replace(/[^0-9-]/g, '');
  const cleanTo = String(to || '').replace(/[^0-9-]/g, '');
  const datePart = cleanFrom && cleanTo && cleanFrom !== cleanTo
    ? `${cleanFrom}-to-${cleanTo}`
    : (cleanFrom || cleanTo || 'range');
  return `table-${num}-history-${datePart}.csv`;
}

export function buildTableHistoryRows(events, { timeZone, multiDay = false } = {}) {
  return asArray(events).map((ev) => [
    ev?.at ? formatAt(ev.at, timeZone, multiDay) : '',
    ev?.at || '',
    historyCategoryOf(ev?.kind),
    ev?.title || '',
    ev?.detail || '',
    ev?.actor || '',
  ]);
}

export function buildTableHistoryCsv(events, { timeZone, multiDay = false } = {}) {
  return buildCsvString({
    headers: ['Time', 'ISO Timestamp', 'Category', 'Event', 'Details', 'Staff / Actor'],
    rows: buildTableHistoryRows(events, { timeZone, multiDay }),
  });
}

export default function TableHistoryPanel({ table, venueName = '' }) {
  const tableId = table?.id;
  const tableNumber = table?.table_number ?? table?.number ?? '';
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const resolvedVenueName = useMemo(() => {
    if (venueName) return venueName;
    try {
      return getStaffData()?.venue_name || '';
    } catch {
      return '';
    }
  }, [venueName]);

  const load = useCallback(async (range, signal) => {
    if (!tableId) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({ table_id: tableId });
      if (range?.from) qs.set('from', range.from);
      if (range?.to) qs.set('to', range.to);
      const res = await commanderFetch(`/api/commander/tables/timeline?${qs.toString()}`, signal ? { signal } : {});
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setError(apiError(res, json, 'Table History'));
        return;
      }
      const payload = apiData(json);
      setData(payload);
      setFrom(payload.from || '');
      setTo(payload.to || '');
      setError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setError('Could Not Load Table History');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [tableId]);

  useEffect(() => {
    const controller = new AbortController();
    load(null, controller.signal);
    return () => controller.abort();
  }, [load]);

  const allEvents = asArray(data?.events);
  const events = useMemo(
    () => filterHistoryEvents(allEvents, categoryFilter),
    [allEvents, categoryFilter]
  );
  const multiDay = Boolean(data && data.from !== data.to);
  const missing = asArray(data?.unavailable);
  const rangeLabel = data
    ? (data.from === data.to ? data.from : `${data.from} To ${data.to}`)
    : (from && to ? (from === to ? from : `${from} To ${to}`) : 'Current Business Day');

  const handleExportCsv = () => {
    if (!events.length) return;
    downloadCsv({
      filename: buildTableHistoryFilename(tableNumber, data?.from || from, data?.to || to),
      headers: ['Time', 'ISO Timestamp', 'Category', 'Event', 'Details', 'Staff / Actor'],
      rows: buildTableHistoryRows(events, { timeZone: data?.time_zone, multiDay }),
    });
  };

  const handlePrintDisputeSheet = () => {
    if (!events.length) return;
    const filterLabel = HISTORY_FILTER_OPTIONS.find((f) => f.key === categoryFilter)?.label || 'All Events';
    openPrintReport({
      title: `Table ${tableNumber} Dispute & Activity History`,
      subtitle: `Date Range: ${rangeLabel} · Filter: ${filterLabel}`,
      venueName: resolvedVenueName,
      summaryPairs: [
        { label: 'Table', value: `Table ${tableNumber}` },
        { label: 'Date Range', value: rangeLabel },
        { label: 'Events Exported', value: String(events.length) },
        { label: 'Event Filter', value: filterLabel },
      ],
      sections: [
        {
          title: 'Chronological Table Event Log',
          headers: ['Time', 'ISO Timestamp', 'Category', 'Event', 'Details', 'Staff / Actor'],
          rows: buildTableHistoryRows(events, { timeZone: data?.time_zone, multiDay }),
        },
      ],
      notice: missing.length > 0
        ? `Unavailable Data Sources During Export: ${missing.join(', ')}.`
        : 'Official Club Commander Chronological Table History For Floor Dispute Resolution.',
      orientation: 'landscape',
    });
  };

  return (
    <section aria-label={`Table ${tableNumber} History`} className="mb-3 rounded-xl border border-[#445E77] bg-[#0A1829] p-3" data-table-history>
      <form
        className="mb-3 flex flex-wrap items-end gap-2"
        onSubmit={(e) => { e.preventDefault(); load({ from, to }); }}
      >
        <label className="flex flex-col text-xs font-semibold text-[#BDD0E2]">
          From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="min-h-11 rounded-lg border border-[#445E77] bg-[#040D18] px-2 text-sm text-white" />
        </label>
        <label className="flex flex-col text-xs font-semibold text-[#BDD0E2]">
          To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="min-h-11 rounded-lg border border-[#445E77] bg-[#040D18] px-2 text-sm text-white" />
        </label>
        <SatinButton
          type="submit"
          variant="primary"
          disabled={loading}
          style={{ minHeight: 44, padding: '0 14px', fontSize: 13, fontWeight: 700 }}
        >
          Show History
        </SatinButton>
        <SatinButton
          variant="secondary"
          disabled={loading || events.length === 0}
          onClick={handleExportCsv}
          aria-label="Export Table History CSV"
          style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700, color: '#86DAFF' }}
        >
          <Download className="h-4 w-4" aria-hidden="true" /> Export CSV
        </SatinButton>
        <SatinButton
          variant="secondary"
          disabled={loading || events.length === 0}
          onClick={handlePrintDisputeSheet}
          aria-label="Print Or Save PDF Dispute Sheet"
          style={{ minHeight: 44, padding: '0 12px', gap: 6, fontSize: 12, fontWeight: 700, color: '#86DAFF' }}
        >
          <Printer className="h-4 w-4" aria-hidden="true" /> Print / PDF Dispute Sheet
        </SatinButton>
      </form>

      {/* Event Category Filter Strip */}
      {allEvents.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter History Events">
          {HISTORY_FILTER_OPTIONS.map((opt) => (
            <SatinChip
              key={opt.key}
              selected={categoryFilter === opt.key}
              onClick={() => setCategoryFilter(opt.key)}
              style={{ minHeight: 44, padding: '0 10px', fontSize: 12, fontWeight: 700 }}
            >
              {opt.label}
            </SatinChip>
          ))}
        </div>
      )}

      {error && <p role="alert" className="text-sm font-semibold text-[#EF4444]">{error}</p>}
      {missing.length > 0 && !error && (
        <p className="mb-2 text-xs font-semibold text-[#22D3EE]">Not Shown, Could Not Be Read: {missing.join(', ')}</p>
      )}
      {loading && !data && (
        <p className="flex items-center gap-2 text-sm text-[#BDD0E2]"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading Table History</p>
      )}
      {data && !error && events.length === 0 && (
        <p className="text-sm text-[#BDD0E2]">
          {allEvents.length > 0
            ? 'No Recorded Events Match This Category Filter'
            : 'No Recorded Events For This Table In This Range'}
        </p>
      )}
      {events.length > 0 && (
        <ol className="max-h-80 space-y-1 overflow-y-auto pr-1">
          {events.map((ev, i) => (
            <li key={`${ev.at}-${ev.kind}-${i}`} className="grid grid-cols-[72px_1fr] gap-2 border-b border-[#132A42] py-1.5 text-sm" data-timeline-kind={ev.kind}>
              <time dateTime={ev.at} className="text-xs font-semibold text-[#86DAFF]">{formatAt(ev.at, data.time_zone, multiDay)}</time>
              <div className="min-w-0">
                <p className="font-semibold text-white">
                  <span className="mr-2 text-[11px] font-semibold text-[#9FB3C8]">{historyCategoryOf(ev.kind)}</span>
                  {ev.title}
                </p>
                {(ev.detail || ev.actor) && (
                  <p className="text-xs text-[#BDD0E2]">{[ev.detail, ev.actor ? `By ${ev.actor}` : null].filter(Boolean).join(', ')}</p>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
