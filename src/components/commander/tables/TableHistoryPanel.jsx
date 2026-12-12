/**
 * Table History: one timeline per table (2026-12-11).
 *
 * Every recorded event of the table in time order, from
 * GET /api/commander/tables/timeline. Defaults to the current venue business
 * day; the From and To dates pick up to 7 business days.
 */
import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';

const KIND_LABELS = {
  game_opened: 'Game', game_closed: 'Game', dealer_in: 'Dealer', dealer_out: 'Dealer',
  call_created: 'Floor Call', call_claimed: 'Floor Call', call_resolved: 'Floor Call', session_started: 'Session', session_ended: 'Session',
  transfer_in: 'Must-Move', transfer_out: 'Must-Move', hold_changed: 'Seat Hold',
};

function formatAt(at, timeZone, multiDay) {
  try {
    return new Date(at).toLocaleString('en-US', {
      timeZone: timeZone || undefined,
      ...(multiDay ? { month: 'short', day: 'numeric' } : {}),
      hour: 'numeric', minute: '2-digit',
    });
  } catch {
    return new Date(at).toLocaleString();
  }
}

export default function TableHistoryPanel({ table }) {
  const tableId = table?.id;
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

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

  const events = asArray(data?.events);
  const multiDay = Boolean(data && data.from !== data.to);
  const missing = asArray(data?.unavailable);

  return (
    <section aria-label={`Table ${table?.table_number ?? ''} History`} className="mb-3 rounded-xl border border-[#445E77] bg-[#0A1829] p-3" data-table-history>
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
        <button type="submit" disabled={loading} className="min-h-11 rounded-lg bg-[#0C55C0] px-3 text-sm font-semibold text-white disabled:opacity-50">
          Show History
        </button>
      </form>

      {error && <p role="alert" className="text-sm font-semibold text-[#EF4444]">{error}</p>}
      {missing.length > 0 && !error && (
        <p className="mb-2 text-xs font-semibold text-[#22D3EE]">Not Shown, Could Not Be Read: {missing.join(', ')}</p>
      )}
      {loading && !data && (
        <p className="flex items-center gap-2 text-sm text-[#BDD0E2]"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading Table History</p>
      )}
      {data && !error && events.length === 0 && (
        <p className="text-sm text-[#BDD0E2]">No Recorded Events For This Table In This Range</p>
      )}
      {events.length > 0 && (
        <ol className="max-h-80 space-y-1 overflow-y-auto pr-1">
          {events.map((ev, i) => (
            <li key={`${ev.at}-${ev.kind}-${i}`} className="grid grid-cols-[72px_1fr] gap-2 border-b border-[#132A42] py-1.5 text-sm" data-timeline-kind={ev.kind}>
              <time dateTime={ev.at} className="text-xs font-semibold text-[#86DAFF]">{formatAt(ev.at, data.time_zone, multiDay)}</time>
              <div className="min-w-0">
                <p className="font-semibold text-white">
                  <span className="mr-2 text-[11px] font-semibold text-[#9FB3C8]">{KIND_LABELS[ev.kind] || 'Event'}</span>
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
